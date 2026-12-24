# SPDX-License-Identifier: GPL-3.0-only
"""Builds src/place_data.js: which country, and region where its holidays differ, each 0.05 degree cell is in.

The plugin looks the phone's position up in this grid, so the position never leaves the phone.

Run after tools/build_holidays.js:
    pip install rasterio pyshp
    python3 tools/build_places.py <folder with the Natural Earth shapefiles>

The folder needs these 1:10m cultural files (.shp, .shx, .dbf) from Natural Earth (public domain,
naturalearthdata.com); the conda-forge package cartopy_offlinedata carries them too:
    ne_10m_admin_0_countries, ne_10m_admin_1_states_provinces_lakes

Output: PLACE_DATA = {cellsPerDegree, codes, cells, missing}
    codes    ["", "CL", "GB-SCT", ...]; "" is the sea
    cells    base64 of (run length, index into codes) pairs, both LEB128 varints. Cells run from 90N 180W
             eastwards, then row by row to the south.
    missing  {"MO": "Macao", ...}: countries on the map that have no holiday list
"""
import base64
import json
import os
import re
import sys
import unicodedata
import warnings

import numpy as np
import shapefile
from affine import Affine
from rasterio.features import rasterize

CELLS_PER_DEGREE = 20
WIDTH, HEIGHT = 360 * CELLS_PER_DEGREE, 180 * CELLS_PER_DEGREE
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')

# Regions the names and ISO codes in the two data sets don't match up for.
UK_PARTS = {'England': 'GB-ENG', 'Scotland': 'GB-SCT', 'Wales': 'GB-WLS', 'Northern Ireland': 'GB-NIR'}
# Places Natural Earth draws as part of another country, which have a holiday list of their own.
OWN_LISTS = {'NL-BQ1': 'BQ-BO', 'NL-BQ2': 'BQ-SA', 'NL-BQ3': 'BQ-SE', 'Bonaire': 'BQ-BO', 'Saba': 'BQ-SA',
             'St. Eustatius': 'BQ-SE', 'Sint Eustatius': 'BQ-SE', 'Christmas Island': 'CX', 'Cocos (Keeling) Islands': 'CC'}
# Provinces the two data sets name differently.
RENAMED = {('IT', 'Bozen'): 'IT-32', ('ES', 'Murcia'): 'ES-MC', ('ES', 'Navarra'): 'ES-NC',
           ('IN', 'Daman and Diu'): 'IN-DD', **{('BA', name): 'BA-SRP' for name in (
               'Trebinje', 'Foča', 'Banja Luka', 'Doboj', 'Bijeljina', 'Vlasenica', 'Sarajevo-romanija')}}
# Plainer names for places without a holiday list.
PLAIN_NAMES = {'KP': 'North Korea', 'LA': 'Laos', 'FK': 'Falkland Islands', 'FM': 'Micronesia',
               'HM': 'Heard and McDonald Islands', 'TF': 'French Southern Territories', 'GS': 'South Georgia'}

# Areas Natural Earth doesn't have, drawn by hand to about 5 km. By code, positions as latitude, longitude:
#   circles  [latitude, longitude, radius in km]: towns, islands and districts with a day of their own. A cell goes
#            to the circle it is deepest inside.
#   outline  holidays that follow old provinces or districts, or a border that is out of date. Repaints the cells
#            inside it that are in one of the regions in `within`. It may run past the coast.
# Left out, so only there to be picked by hand: districts where only some parishes keep the day (in Bavaria, Saxony
# and Thuringia), and Guatemala's San Pedro y San Pablo.
DRAWN_AREAS = os.path.join(ROOT, 'tools', 'drawn_areas.json')


def load_holiday_places():
    text = open(os.path.join(ROOT, 'src', 'holiday_data.js'), encoding='utf-8').read()
    return json.loads(re.search(r'var HOLIDAY_DATA = (.*);\n', text).group(1))['places']


def simplify(name):
    decomposed = unicodedata.normalize('NFD', name or '')
    return ''.join(letter for letter in decomposed if letter.isalnum()).lower()


def country_code(record):
    for field in ('ISO_A2_EH', 'ISO_A2'):
        if record[field] and record[field] != '-99':
            return record[field]
    return None


def region_code(record, regions):
    """The holiday list's code for a Natural Earth province, or None. regions: {code: name} of its country."""
    country = record['iso_a2']
    renamed = RENAMED.get((country, record['name']))
    if renamed in regions:
        return renamed
    if country == 'GB':
        return UK_PARTS.get(record['geonunit'])
    by_code = f"{country}-{(record['iso_3166_2'] or '').split('-')[-1]}"
    by_larger_region = f"{country}-{(record['region_cod'] or '').split('.')[-1]}"
    for code in (by_code, by_larger_region):
        if code in regions:
            return code
    names = {simplify(record[field]) for field in ('name', 'name_en', 'name_alt', 'gn_name', 'woe_name', 'region')}
    return next((code for code, name in regions.items() if simplify(name) in names), None)


def append_varint(output, number):
    while number > 127:
        output.append(number & 127 | 128)
        number >>= 7
    output.append(number)


def main(folder):
    warnings.filterwarnings('ignore', message='Specified encoding')
    places = load_holiday_places()
    regions_of = {}
    for code, place in places.items():
        if '-' in code:
            regions_of.setdefault(code.split('-')[0], {})[code] = place['name']

    codes, index_of, shapes, missing, unmatched = [''], {}, [], {}, {}

    def add(shape, code):
        if code not in index_of:
            index_of[code] = len(codes)
            codes.append(code)
        shapes.append((shape.__geo_interface__, index_of[code]))

    def read(name):
        return shapefile.Reader(os.path.join(folder, name + '.shp'), encoding='utf-8').iterShapeRecords()

    region_shapes, whole_country = [], set()
    for item in read('ne_10m_admin_1_states_provinces_lakes'):
        record = item.record
        if not item.shape.points:
            continue
        own = OWN_LISTS.get(record['iso_3166_2']) or OWN_LISTS.get(record['name'])
        if own:
            region_shapes.append((item.shape, own))
            continue
        regions = regions_of.get(record['iso_a2'], {})
        if not any('days' in places[code] for code in regions):
            whole_country.add(record['iso_a2'])
            continue
        code = region_code(record, regions)
        if code is None:
            unmatched.setdefault(record['iso_a2'], []).append(record['name'])
        if code and 'days' in places[code]:
            region_shapes.append((item.shape, code))
        else:
            whole_country.add(record['iso_a2'])

    # Where every province has its own list, only the provinces are drawn. Their shapes leave big lakes out, and
    # a blank cell gets the nearest place, so a lakeside city still gets its province.
    divided = {region.split('-')[0] for _, region in region_shapes} - whole_country
    for item in read('ne_10m_admin_0_countries'):
        code = country_code(item.record)
        if code and code not in divided:
            add(item.shape, code)
            if code not in places:
                missing[code] = PLAIN_NAMES.get(code, item.record['NAME_LONG'])

    for shape, code in region_shapes:
        add(shape, code)

    transform = Affine(1 / CELLS_PER_DEGREE, 0, -180, 0, -1 / CELLS_PER_DEGREE, 90)
    size = {'out_shape': (HEIGHT, WIDTH), 'transform': transform, 'dtype': 'int32'}
    grid = rasterize(shapes, **size)
    # Places smaller than a cell can miss every cell centre: mark each cell they touch.
    present = set(np.unique(grid))
    has_regions = {codes[index].split('-')[0] for index in present if '-' in codes[index]}
    lost = [(shape, index) for shape, index in shapes if index not in present and codes[index] not in has_regions]
    if lost:
        touched = rasterize(lost, all_touched=True, **size)
        grid = np.where(touched, touched, grid)

    with open(DRAWN_AREAS, encoding='utf-8') as file:
        drawn_areas = json.load(file)
    # All masks come from the borders as they were, so the order of the outlines doesn't matter.
    borders = grid.copy()
    for code, area in drawn_areas.items():
        if 'outline' not in area:
            continue
        if code not in index_of:
            index_of[code] = len(codes)
            codes.append(code)
        outline = [(longitude, latitude) for latitude, longitude in area['outline']]
        inside = rasterize([({'type': 'Polygon', 'coordinates': [outline + outline[:1]]}, 1)], **size)
        grid[(inside == 1) & np.isin(borders, [index_of[region] for region in area['within']])] = index_of[code]

    # How deep each cell is inside the best circle so far: 1 is the edge, 0 the centre.
    depth = np.full(grid.shape, 1.0)
    before = grid.copy()
    for code, area in drawn_areas.items():
        if 'circles' not in area:
            continue
        index_of[code] = len(codes)
        codes.append(code)
        region = code.rsplit('-', 1)[0]
        parent = index_of.get(region, index_of.get(code.split('-')[0]))
        for latitude, longitude, radius in area['circles']:
            top, left = int((90 - latitude - 1) * CELLS_PER_DEGREE), int((longitude + 180 - 1.5) * CELLS_PER_DEGREE)
            window = np.s_[top:top + 2 * CELLS_PER_DEGREE, left:left + 3 * CELLS_PER_DEGREE]
            rows, columns = np.mgrid[window]
            north = (90 - (rows + 0.5) / CELLS_PER_DEGREE - latitude) * 111.2
            east = ((columns + 0.5) / CELLS_PER_DEGREE - 180 - longitude) * 111.2 * np.cos(np.radians(latitude))
            deepness = np.hypot(north, east) / radius
            inside = (deepness < depth[window]) & (before[window] == parent)
            grid[window][inside] = index_of[code]
            depth[window][inside] = deepness[inside]

    flat = grid.ravel()
    starts = np.concatenate(([0], np.flatnonzero(np.diff(flat)) + 1, [flat.size]))
    cells = bytearray()
    for start, end in zip(starts[:-1], starts[1:]):
        append_varint(cells, int(end - start))
        append_varint(cells, int(flat[start]))

    data = {'cellsPerDegree': CELLS_PER_DEGREE, 'codes': codes, 'cells': base64.b64encode(cells).decode(), 'missing': missing}
    header = ('// Generated by tools/build_places.py from Natural Earth borders (public domain, naturalearthdata.com).\n'
              '// Do not edit.\n')
    output = os.path.join(ROOT, 'src', 'place_data.js')
    with open(output, 'w', encoding='utf-8') as file:
        file.write(f"{header}var PLACE_DATA = {json.dumps(data, ensure_ascii=False, separators=(',', ':'))};\n")
    absent = [code for code, place in places.items()
              if ('days' in place) and code not in index_of]
    print(os.path.getsize(output), 'bytes,', len(codes) - 1, 'places on the map')
    print('no holiday list:', missing)
    print('provinces without a match:', unmatched)
    print('lists not on the map:', absent)


if __name__ == '__main__':
    main(sys.argv[1])
