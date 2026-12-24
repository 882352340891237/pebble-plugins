# SPDX-License-Identifier: GPL-3.0-only
"""Builds src/coast_data.js: the world's coastline, and which tide station each stretch of it belongs to.

Run after tools/build_stations.py:
    pip install numba numpy rasterio shapely
    python3 tools/build_coast.py <folder with gshhs_f.dat and gshhsmeta_f.dat>

Source: GSHHG 2.3.6 by Paul Wessel and Walter H. F. Smith (LGPL 3 or later,
https://www.soest.hawaii.edu/pwessel/gshhg/), in the form the Python package basemap-data-hires carries it.

A stretch of coast belongs to the station that is nearest by water, not in a straight line: two harbours can be a
short walk apart and hours apart in their tides. The way is found on a grid of about 140 m, where crossing land costs
LAND_COST times as much as water. That lets a boat through a harbour mouth the map has closed, but not over a neck of
land.

Output: COAST_DATA = {unitsPerDegree, stationCount, riverStations, tiles}
    stationCount   how many stations the numbers below refer to, in the order of STATION_DATA
    riverStations  numbers of the stations farther than MAX_SNAP_KM from any water on the map
    tiles          {"south,west": base64 of varints}, one for each square degree with a coast in it. Each line in it is:
                   station number + 1 (0 for none), number of points, first point's y and x, then zigzag steps
                   to each next point. y and x count units from the tile's south-west corner. Land is on the left.
"""
import base64
import heapq
import json
import math
import os
import re
import sys
from multiprocessing import Pool

import numba
import numpy as np
import shapely
from rasterio.features import rasterize
from rasterio.transform import Affine

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
KM_PER_DEGREE = 111.2
UNITS_PER_DEGREE = 1000       # about 110 m; most steps then fit in one byte
LAND_LEVELS = (1, 5)          # land, and the edge of Antarctica's ice
CELLS_PER_DEGREE = 800        # north to south; east to west is made about as wide in km
LAND_COST = 50
REACH_KM = 30                 # by water, from a station
MAX_SNAP_KM = 3
LABEL_KM = 1                  # a straight stretch longer than this is looked at in parts, as it can change station
CHUNK = 2000                  # points simplified at a time, each with the tolerance and scale of its latitude


# Rougher where few people live, to keep the file small.
def tolerance_km(latitude):
    if abs(latitude) > 66:
        return 3
    return 1 if latitude > 58 else 0.6


def smallest_island_km2(latitude):
    return 30 if abs(latitude) > 66 else 4 if latitude > 58 else 1


def read_land(folder):
    """Every land polygon as an array of (longitude, latitude), closed, with land on the left."""
    points = np.fromfile(os.path.join(folder, 'gshhs_f.dat'), dtype='<f4')
    rings = []
    for line in open(os.path.join(folder, 'gshhsmeta_f.dat'), encoding='ascii'):
        level, area, _, _, _, start, size, _ = line.split()
        if int(level) not in LAND_LEVELS:
            continue
        ring = points[int(start) // 4:(int(start) + int(size)) // 4].reshape(-1, 2).astype(float)
        if len(ring) < 4:
            continue
        x, y = ring[:, 0], ring[:, 1]
        if np.sum((x[1:] - x[:-1]) * (y[1:] + y[:-1])) > 0:
            ring = ring[::-1]
        rings.append((float(area), ring))
    return rings


def read_stations():
    text = open(os.path.join(ROOT, 'src', 'station_data.js'), encoding='utf-8').read()
    data = json.loads(re.search(r'var STATION_DATA = (.*);\n', text).group(1))
    return [(row[2] / 1000, row[3] / 1000) for rows in data.values() for row in rows]


def is_map_edge(a, b):
    """The sides polygons get where the map is cut at the date line and around the South Pole."""
    return (abs(abs(a[0]) - 180) < 1e-3 and abs(abs(b[0]) - 180) < 1e-3) or min(a[1], b[1]) < -89


def simplify(ring):
    pieces = []
    for start in range(0, len(ring) - 1, CHUNK):
        piece = ring[start:start + CHUNK + 1]
        latitude = piece[:, 1].mean()
        scale = np.array([KM_PER_DEGREE * math.cos(math.radians(latitude)), KM_PER_DEGREE])
        line = shapely.simplify(shapely.linestrings(piece * scale), tolerance_km(latitude), preserve_topology=False)
        pieces.append(shapely.get_coordinates(line) / scale)
    return pieces


def split_by_tile(points):
    """Yields (south, west, [(x, y), ...]) for a line, cut where it crosses a whole degree."""
    current, tile = [], None
    for a, b in zip(points[:-1], points[1:]):
        if is_map_edge(a, b):
            if current:
                yield (*tile, current)
            current, tile = [], None
            continue
        cuts = {0.0, 1.0}
        for axis in (0, 1):
            low, high = sorted((a[axis], b[axis]))
            for degree in range(math.ceil(low), math.floor(high) + 1):
                if low < degree < high:
                    cuts.add((degree - a[axis]) / (b[axis] - a[axis]))
        cuts = sorted(cuts)
        for start, end in zip(cuts[:-1], cuts[1:]):
            first, last = a + (b - a) * start, a + (b - a) * end
            middle = (first + last) / 2
            here = (math.floor(middle[1]), min(179, math.floor(middle[0])))
            if here != tile:
                if current:
                    yield (*tile, current)
                current, tile = [first], here
            current.append(last)
    if current:
        yield (*tile, current)


def subdivide(points):
    """The line with points added so no step is longer than LABEL_KM, and which of its points were added."""
    divided, added = [points[0]], [False]
    for a, b in zip(points[:-1], points[1:]):
        km = math.hypot((b[0] - a[0]) * math.cos(math.radians(a[1])), b[1] - a[1]) * KM_PER_DEGREE
        parts = max(1, math.ceil(km / LABEL_KM))
        for part in range(1, parts + 1):
            divided.append(a + (b - a) * part / parts)
            added.append(part < parts)
    return divided, added


@numba.njit
def spread(costs, seeds, cell_km, reach_km):
    """The number of the nearest seed for each cell, by cost, or -1. seeds: [(cost so far, row, column, number)]."""
    height, width = costs.shape
    best = np.full((height, width), np.inf)
    owner = np.full((height, width), -1, np.int32)
    queue = []
    for cost, row, column, number in seeds:
        if cost < best[int(row), int(column)]:
            best[int(row), int(column)] = cost
            owner[int(row), int(column)] = int(number)
            queue.append((cost, int(row), int(column)))
    heapq.heapify(queue)
    while queue:
        cost, row, column = heapq.heappop(queue)
        if cost > best[row, column]:
            continue
        for down in (-1, 0, 1):
            for right in (-1, 0, 1):
                y, x = row + down, column + right
                if (down == 0 and right == 0) or not (0 <= y < height and 0 <= x < width):
                    continue
                length = 1.4142 if down and right else 1.0
                step = cost + length * cell_km * (costs[y, x] + costs[row, column]) / 2
                if step <= reach_km and step < best[y, x]:
                    best[y, x] = step
                    owner[y, x] = owner[row, column]
                    heapq.heappush(queue, (step, y, x))
    return owner


class Labeller:
    """Works out the station of coast points, a tile at a time."""

    def __init__(self, land, stations):
        self.polygons = [shapely.make_valid(shapely.polygons(ring)) for _, ring in land]
        self.tree = shapely.STRtree(self.polygons)
        self.stations = stations

    def grid(self, south, west):
        """The tile with room around it for REACH_KM: (is it land, function from position to cell, cell size in km)."""
        stretch = 1 / max(0.05, math.cos(math.radians(south + 0.5)))
        margin = (REACH_KM + 2) / KM_PER_DEGREE
        bounds = (west - margin * stretch, south - margin, west + 1 + margin * stretch, south + 1 + margin)
        step_y, step_x = 1 / CELLS_PER_DEGREE, stretch / CELLS_PER_DEGREE
        height, width = int((bounds[3] - bounds[1]) / step_y) + 1, int((bounds[2] - bounds[0]) / step_x) + 1
        shapes = []
        # Look on the other side of the date line too.
        for shift in (-360, 0, 360):
            box = shapely.box(bounds[0] + shift, bounds[1], bounds[2] + shift, bounds[3])
            for number in self.tree.query(box):
                part = shapely.clip_by_rect(self.polygons[number], *box.bounds)
                if not part.is_empty:
                    shapes.append(shapely.transform(part, lambda points, by=shift: points - [by, 0]))
        transform = Affine(step_x, 0, bounds[0], 0, -step_y, bounds[3])
        is_land = np.zeros((height, width), np.uint8)
        if shapes:
            is_land = rasterize([(shape, 1) for shape in shapes if shape.area > 0] or [(shapely.box(*[bounds[0]] * 4), 0)],
                                out_shape=(height, width), transform=transform, dtype='uint8')

        def to_cell(latitude, longitude):
            longitude = (longitude - west - 0.5 + 540) % 360 - 180 + west + 0.5
            return int((bounds[3] - latitude) / step_y), int((longitude - bounds[0]) / step_x)
        return is_land, to_cell, KM_PER_DEGREE * step_y

    def label(self, job):
        """[(south, west, points)] of one tile -> the station numbers of the points, and the stations by water."""
        (south, west), lines = job
        is_land, to_cell, cell_km = self.grid(south, west)
        height, width = is_land.shape
        reach = int(MAX_SNAP_KM / cell_km)
        seeds, by_water = [], set()
        for number, (latitude, longitude) in enumerate(self.stations):
            row, column = to_cell(latitude, longitude)
            if not (0 <= row < height and 0 <= column < width):
                continue
            top, left = max(0, row - reach), max(0, column - reach)
            rows, columns = np.nonzero(is_land[top:row + reach + 1, left:column + reach + 1] == 0)
            if not len(rows):
                continue
            away = np.hypot(rows + top - row, columns + left - column)
            nearest = int(away.argmin())
            if away[nearest] <= reach:
                seeds.append((away[nearest] * cell_km, rows[nearest] + top, columns[nearest] + left, number))
                by_water.add(number)
        if not seeds:
            return [[-1] * len(points) for points in lines], by_water
        costs = np.where(is_land == 1, float(LAND_COST), 1.0)
        owner = spread(costs, np.array(seeds, dtype=float), cell_km, REACH_KM)
        # The simplified line can run this far inland of the real shore.
        look = math.ceil(1.5 * tolerance_km(south) / cell_km)
        labels = []
        for points in lines:
            found = []
            for x, y in points:
                row, column = to_cell(y, x)
                top, left = max(0, row - look), max(0, column - look)
                window = np.s_[top:row + look + 1, left:column + look + 1]
                rows, columns = np.nonzero((is_land[window] == 0) & (owner[window] >= 0))
                if len(rows):
                    nearest = np.hypot(rows + top - row, columns + left - column).argmin()
                    found.append(int(owner[window][rows[nearest], columns[nearest]]))
                else:
                    found.append(-1)
            labels.append(found)
        return labels, by_water


def append_varint(output, number):
    while number > 127:
        output.append(number & 127 | 128)
        number >>= 7
    output.append(number)


def encode_line(output, south, west, points, station):
    whole = [(round((y - south) * UNITS_PER_DEGREE), round((x - west) * UNITS_PER_DEGREE)) for x, y in points]
    whole = whole[:1] + [b for a, b in zip(whole[:-1], whole[1:]) if a != b]
    if len(whole) < 2:
        return
    append_varint(output, station + 1)
    append_varint(output, len(whole))
    append_varint(output, whole[0][0])
    append_varint(output, whole[0][1])
    for a, b in zip(whole[:-1], whole[1:]):
        for step in (b[0] - a[0], b[1] - a[1]):
            append_varint(output, step * 2 if step >= 0 else -step * 2 - 1)


labeller = None


def label_tile(job):
    return job[0], labeller.label(job)


def main(folder):
    global labeller
    land = read_land(folder)
    stations = read_stations()
    tiles = {}
    for area, ring in land:
        if area < smallest_island_km2(ring[:, 1].mean()):
            continue
        for piece in simplify(ring):
            for south, west, points in split_by_tile(piece):
                tiles.setdefault((south, west), []).append(points)
    print(len(tiles), 'tiles,', sum(len(points) for lines in tiles.values() for points in lines), 'points')

    def has_station(south, west):
        stretch = 1 / max(0.05, math.cos(math.radians(south + 0.5)))
        margin = REACH_KM / KM_PER_DEGREE
        return any(south - margin < latitude < south + 1 + margin and
                   abs((longitude - west - 0.5 + 540) % 360 - 180) < 0.5 + margin * stretch
                   for latitude, longitude in stations)

    labeller = Labeller(land, stations)
    divided = {tile: [subdivide(points) for points in lines] for tile, lines in tiles.items() if has_station(*tile)}
    jobs = [(tile, [points for points, _ in lines]) for tile, lines in divided.items()]
    labels, by_water = {}, set()
    with Pool() as pool:
        for tile, (found, seen) in pool.imap_unordered(label_tile, jobs):
            labels[tile] = found
            by_water |= seen

    encoded = {}
    for tile, lines in sorted(tiles.items()):
        output = bytearray()
        for number, points in enumerate(lines):
            owners = [-1] * len(points)
            if tile in divided:
                # Of the added points, keep those where the station changes.
                points, added = divided[tile][number]
                owners = labels[tile][number]
                kept = [i for i in range(len(points)) if not added[i] or owners[i] != owners[i - 1]]
                points, owners = [points[i] for i in kept], [owners[i] for i in kept]
            start = 0
            # A step between two points goes to the first one's station.
            for i in range(1, len(points)):
                if i == len(points) - 1 or owners[i] != owners[start]:
                    encode_line(output, *tile, points[start:i + 1], owners[start])
                    start = i
        if output:
            encoded[f'{tile[0]},{tile[1]}'] = base64.b64encode(output).decode()
    river = [number for number in range(len(stations)) if number not in by_water]
    data = {'unitsPerDegree': UNITS_PER_DEGREE, 'stationCount': len(stations), 'riverStations': river, 'tiles': encoded}
    header = ('// Generated by tools/build_coast.py. Do not edit.\n'
              '// Coastline from GSHHG 2.3.6 by Paul Wessel and Walter H. F. Smith, simplified, with a tide station added to\n'
              '// each stretch. Licence: LGPL 3 or later, https://www.gnu.org/licenses/lgpl-3.0.html\n')
    path = os.path.join(ROOT, 'src', 'coast_data.js')
    with open(path, 'w', encoding='utf-8') as file:
        file.write(f"{header}var COAST_DATA = {json.dumps(data, separators=(',', ':'))};\n")
    print(os.path.getsize(path), 'bytes,', len(river), 'river stations of', len(stations))


if __name__ == '__main__':
    main(sys.argv[1])
