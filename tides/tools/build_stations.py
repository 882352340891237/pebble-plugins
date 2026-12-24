#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Builds src/station_data.js: the stations of the official tide services.

Run now and then, as stations rarely change: python3 tools/build_stations.py

Sources, all free and without a key:
    chs     Canadian Hydrographic Service, stations with high and low water predictions
    linz    Land Information New Zealand, daily tide tables
    marine  Marine Institute, Ireland
    noaa    NOAA CO-OPS tide prediction stations, United States and Pacific
Norway's Kartverket needs no list: it answers for any point on its coast.

Output: STATION_DATA = {service: [[id, name, latitude, longitude], ...]}, positions in thousandths of a degree.
A name of 0 means the id is the name.
"""
import datetime
import json
import os
import re
import urllib.parse
import urllib.request

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
LINZ_TABLES = 'https://static.charts.linz.govt.nz/tide-tables/maj-ports/csv/'
# LINZ has no list to read, so these are the names of its files.
LINZ_PORTS = [
    'Akaroa', 'Anakakata Bay', 'Anawhata', 'Auckland', 'Ben Gunn Wharf', 'Bluff', 'Castlepoint', 'Charleston',
    'Deep Cove', 'Dargaville', 'Dog Island', 'Dunedin', 'Elaine Bay', 'Elie Bay', 'Fishing Rock - Raoul Island',
    'Flour Cask Bay', 'Fresh Water Basin', 'Gisborne', 'Green Island', 'Halfmoon Bay - Oban', 'Havelock',
    'Helensville', 'Huruhi Harbour', 'Jackson Bay', 'Kaikōura', 'Kaingaroa - Chatham Island', 'Kaiteriteri',
    'Kaituna River Entrance', 'Kawhia', 'Korotiti Bay', 'Leigh', 'Long Island', 'Lottin Point - Wakatiri',
    'Lyttelton', 'Mana Marina', 'Manu Bay', 'Māpua', 'Marsden Point', 'Motuara Island', 'Moturiki Island',
    'Napier', 'Nelson', 'New Brighton Pier', 'North Cape - Otou', 'Oamaru', 'Ōkukari Bay', 'Omaha Bridge',
    'Ōmokoroa', 'Onehunga', 'Opononi', 'Ōpōtiki Wharf', 'Opua', 'Owenga - Chatham Island', 'Paratutae Island',
    'Picton', 'Pouto Point', 'Port Chalmers', 'Port Ōhope Wharf', 'Port Taranaki', 'Raglan', 'Rangatira Point',
    'Rangitaiki River Entrance', 'Richmond Bay', 'Riverton - Aparima', 'Scott Base', 'Spit Wharf',
    'Sumner Head', 'Tarakohe', 'Tauranga', 'Te Weka Bay', 'Thames', 'Timaru', 'Town Basin',
    'Waihopai River Entrance', 'Waitangi - Chatham Island', 'Weiti River Entrance', 'Welcombe Bay',
    'Wellington', 'Westport', 'Whakatāne', 'Whanganui River Entrance', 'Whangārei', 'Whangaroa', 'Whitianga',
    'Wilson Bay',
]


def fetch(url):
    request = urllib.request.Request(url, headers={'User-Agent': 'pebble-tides-plugin'})
    return urllib.request.urlopen(request, timeout=60).read().decode('utf-8-sig')


def thousandths(degrees):
    return round(float(degrees) * 1000)


def degrees_from_text(text):
    """46°36'S -> -46.6"""
    whole, minutes, side = re.match(r"(\d+)°([\d.]+)'?([NSEW])", text.strip()).groups()
    return (int(whole) + float(minutes) / 60) * (-1 if side in 'SW' else 1)


def linz_stations():
    year = datetime.date.today().year
    rows = []
    for port in LINZ_PORTS:
        header = fetch(LINZ_TABLES + urllib.parse.quote(f'{port} {year}.csv')).split('\n')[0].split(',')
        rows.append([port, 0, thousandths(degrees_from_text(header[2])), thousandths(degrees_from_text(header[3]))])
    return rows


def without_shouting(name):
    """SAN FRANCISCO (Golden Gate) -> San Francisco (Golden Gate)"""
    return re.sub(r'\b[A-Z][A-Z]{2,}\b', lambda word: word[0] if word[0] in ('USCG', 'NASA', 'USA') else word[0].title(), name)


# NOAA lists it on the wrong side of the date line.
NOAA_LONGITUDE_FIXES = {'TPT2891': -169.917}


def noaa_stations():
    url = 'https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json?type=tidepredictions'
    rows = []
    for station in json.loads(fetch(url))['stations']:
        name = without_shouting(' '.join(station['name'].split()))
        state = station['state']
        if state and not re.search(rf'\b{state}\b', name):
            name += f', {state}'
        longitude = NOAA_LONGITUDE_FIXES.get(station['id'], station['lng'])
        rows.append([station['id'], name, thousandths(station['lat']), thousandths(longitude)])
    return rows


def chs_stations():
    url = 'https://api-iwls.dfo-mpo.gc.ca/api/v1/stations?time-series-code=wlp-hilo'
    return [[station['id'], station['officialName'], thousandths(station['latitude']), thousandths(station['longitude'])]
            for station in json.loads(fetch(url))
            if any(series['code'] == 'wlp-hilo' for series in station.get('timeSeries', []))]


def marine_stations():
    url = 'https://erddap.marine.ie/erddap/tabledap/IMI_TidePrediction_HighLow.json?stationID,latitude,longitude&distinct()'
    return [[station, station.replace('_', ' '), thousandths(latitude), thousandths(longitude)]
            for station, latitude, longitude in json.loads(fetch(url))['table']['rows']]


def main():
    data = {'chs': chs_stations(), 'linz': linz_stations(), 'marine': marine_stations(), 'noaa': noaa_stations()}
    output = os.path.join(ROOT, 'src', 'station_data.js')
    with open(output, 'w', encoding='utf-8') as file:
        file.write('// Generated by tools/build_stations.py, which says where each list is from. Do not edit.\n')
        file.write(f"var STATION_DATA = {json.dumps(data, ensure_ascii=False, separators=(',', ':'))};\n")
    print(os.path.getsize(output), 'bytes,', {service: len(rows) for service, rows in data.items()})


if __name__ == '__main__':
    main()
