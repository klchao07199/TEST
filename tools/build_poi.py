# 產生 public/data/fuel.json、parking.json 的整理程式（開發時在電腦上執行，App 執行時不會用到）
# 輸入檔（同一資料夾）：tw_places.parquet、tw_infra.parquet（Overture Maps 2026-11-18 台灣範圍）、cpc.json（中油 vipmbr.cpc.com.tw/opendata/getstationinfo）、tpe2.json（臺北市 TCMSV_alldesc.json）
import pyarrow.parquet as pq, json, re, math, collections, os
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'data')  # 輸出到專案的 public/data
from shapely import wkb
from shapely.geometry import Point

def dist(a, b):
    dx = (a[0]-b[0]) * 111320 * math.cos(math.radians(a[1])); dy = (a[1]-b[1]) * 110540
    return math.hypot(dx, dy)

class Grid:
    def __init__(s): s.g = collections.defaultdict(list)
    def key(s, p): return (int(p[0]/0.002), int(p[1]/0.002))
    def near(s, p, r):
        k = s.key(p); out = []
        for i in (-1,0,1):
            for j in (-1,0,1): out += [x for x in s.g[(k[0]+i,k[1]+j)] if dist(x['p'], p) <= r]
        return out
    def add(s, x): s.g[s.key(x['p'])].append(x)

places = pq.read_table('tw_places.parquet').to_pylist()
def addr_of(r):
    a = (r['addresses'] or [{}])[0] or {}
    parts = [a.get('region') or '', a.get('locality') or '', a.get('freeform') or '']
    s = ''.join(x for x in parts if x)
    return s.replace('台灣','').replace('Taiwan','').strip()
def pt(r): b=r['bbox']; return [round((b['xmin']+b['xmax'])/2,6), round((b['ymin']+b['ymax'])/2,6)]
TW = lambda p: 119.3 <= p[0] <= 122.2 and 21.8 <= p[1] <= 26.4

# ---------------- 加油站
BR = [('中油', r'中油|CPC|台灣中油|臺灣中油'), ('台塑', r'台塑|臺塑|Formosa'), ('全國', r'全國'), ('福懋', r'福懋'), ('台亞', r'台亞'), ('統一精工', r'速邁樂|統一精工'), ('北基', r'北基'), ('山隆', r'山隆'), ('西歐', r'西歐'), ('千越', r'千越')]
def brand(name, br):
    s = f"{name or ''} {br or ''}"
    for b, rx in BR:
        if re.search(rx, s, re.I): return b
    return ''
fuel = []; fg = Grid(); skip = collections.Counter()
for r in places:
    cat = ((r['taxonomy'] or {}).get('primary') or '')
    if cat not in ('gas_station', 'fueling_station'): continue
    name = re.sub(r'[\ud800-\udfff\ufffd]', '', ((r['names'] or {}).get('primary') or '')).strip()
    if (r['confidence'] or 0) < 0.5: skip['低可信度'] += 1; continue
    if (r['operating_status'] or '') in ('permanently_closed', 'closed'): skip['已歇業'] += 1; continue
    if re.search(r'漁船|漁港|機車行|充電|換電|Gogoro|GoStation|洗車廠', name, re.I): skip['非汽車加油'] += 1; continue
    if re.search(r'暫停營業|停業|歇業|結束營業', name): skip['暫停營業'] += 1; continue
    # 名稱要像加油站（Overture 把瓦斯行、煤氣行甚至無關商家也歸在 gas_station）
    if not re.search(r'加油|加氣站|油站|石油|Shell|Mech|Smile|速邁樂|台糖|好市多|Costco|全國|台塑|臺塑|福懋|台亞|山隆|北基|西歐|千越', name, re.I) or (
        re.search(r'煤氣|瓦斯行|瓦斯有限|瓦斯廚具|液化石油氣有限|廚具|仲介|網站|SEO|算命|風水|會館|輪胎|出租|大學|資訊', name) and '加氣站' not in name):
        skip['不像加油站'] += 1; continue
    p = pt(r)
    if not TW(p) or not name: continue
    b = brand(name, ((r['brand'] or {}).get('names') or {}).get('primary'))
    kind = 'lpg' if re.search(r'加氣|LPG|液化', name) else 'fuel'
    x = {'p': p, 'n': name, 'a': addr_of(r), 'b': b, 'k': kind, 'c': r['confidence']}
    dup = [y for y in fg.near(p, 120) if y['k'] == kind and (y['b'] == b or not y['b'] or not b)]
    if dup:
        y = max(dup, key=lambda z: z['c'])
        if x['c'] > y['c']: y.update({k: v for k, v in x.items() if k != 'p'})
        skip['重複'] += 1; continue
    fg.add(x); fuel.append(x)
# 中油官方（營業中、非漁船站）優先；Overture 的站離中油站 150 m 內視為同一站
cpc = json.load(open('cpc.json', encoding='utf-8-sig'))
cpcs = []; cg = Grid()
for r in cpc:
    if r['類別'] == '漁船站' or str(r['營業中']) != '1': continue
    if re.search(r'暫停營業|停業|歇業|關閉|結束營業', r['站名'] or ''): skip['暫停營業'] += 1; continue
    try: p = [round(float(r['經度']), 6), round(float(r['緯度']), 6)]
    except Exception: continue
    if not TW(p): continue
    fl = (1 if r['無鉛92'] else 0) | (2 if r['無鉛95'] else 0) | (4 if r['無鉛98'] else 0) | (8 if r['超柴'] else 0) | (16 if r['刷卡自助'] or r['自助柴油站'] else 0) | (32 if r['國道高速公路'] else 0)
    x = {'p': p, 'n': '中油' + r['站名'], 'a': (r['縣市'] or '') + (r['鄉鎮區'] or '') + (r['地址'] or ''), 'b': '中油', 'k': 'fuel', 'h': r['營業時間'] or '', 'f': fl, 'c': 1}
    cg.add(x); cpcs.append(x)
others = []
for x in fuel:
    if cg.near(x['p'], 150): skip['同中油站'] += 1; continue
    if x['b'] == '中油': skip['中油已不在官方名單'] += 1; continue
    others.append(x)
fuel = cpcs + others
print('加油站', len(fuel), dict(skip), collections.Counter(x['b'] or '其他' for x in fuel).most_common())

# ---------------- 停車場
park = []; pg = Grid(); ps = collections.Counter()
def add_park(x, r=60):
    dup = [y for y in pg.near(x['p'], r)]
    if dup:
        y = dup[0]
        for k in ('n', 'a', 'cap', 'fee'):
            if x.get(k) and (not y.get(k) or (k == 'n' and y.get('src') == 'osm' and y['n'] == '')): y[k] = x[k]
        ps['重複合併'] += 1; return
    pg.add(x); park.append(x)

# 1. 台北市官方
tpe = json.load(open('tpe2.json', encoding='utf-8-sig'))['data']['park']
for r in tpe:
    if not r.get('totalcar'): ps['台北無汽車格'] += 1; continue
    e = ((r.get('EntranceCoord') or {}).get('EntrancecoordInfo') or [{}])[0]
    try: p = [round(float(e['Ycod']), 6), round(float(e['Xcod']), 6)]
    except Exception: ps['台北無座標'] += 1; continue
    if not TW(p): continue
    fee = (r.get('payex') or '')
    m = re.search(r'計時\s*(\d+)\s*元', fee)
    add_park({'p': p, 'n': r['name'], 'a': '臺北市' + (r.get('area') or '') + (r.get('address') or ''), 'cap': int(r['totalcar']), 'fee': f"{m.group(1)}元/時" if m else '', 'src': 'tpe'})
# 2. Overture 地點
for r in places:
    cat = ((r['taxonomy'] or {}).get('primary') or '')
    if cat != 'parking': continue
    name = ((r['names'] or {}).get('primary') or '').strip()
    if (r['confidence'] or 0) < 0.5 or not name: ps['地點略過'] += 1; continue
    if re.search(r'機車|自行車|腳踏車|單車|員工|專用|月租|YouBike|暫停營業|停業|歇業', name): ps['非一般汽車'] += 1; continue
    p = pt(r)
    if TW(p): add_park({'p': p, 'n': name, 'a': addr_of(r), 'src': 'ov'})
# 3. OpenStreetMap
infra = pq.read_table('tw_infra.parquet').to_pylist()
for r in infra:
    if r['class'] != 'parking': continue
    tags = dict(r['source_tags'] or [])
    if tags.get('access') in ('private', 'no', 'permit', 'delivery') or tags.get('access', '').startswith('私人'): ps['私人'] += 1; continue
    if tags.get('parking') in ('street_side', 'lane', 'sheds', 'carports', 'garage_boxes', 'motorcycle') or tags.get('motorcar') == 'no': ps['路邊/機車'] += 1; continue
    name = ((r['names'] or {}).get('primary') or '').strip()
    if re.search(r'機車|自行車|腳踏車|單車|員工|專用|月租|YouBike', name): ps['非一般汽車'] += 1; continue
    g = wkb.loads(r['geometry'])
    c = g.centroid if g.geom_type != 'Point' else g
    p = [round(c.x, 6), round(c.y, 6)]
    if not TW(p): continue
    area = 0
    if g.geom_type in ('Polygon', 'MultiPolygon'):
        area = g.area * (111320 * math.cos(math.radians(p[1]))) * 110540
    cap = int(tags['capacity']) if str(tags.get('capacity', '')).isdigit() else None
    if not name and (area < 400 and not (cap and cap >= 15)): ps['小型無名'] += 1; continue
    kind = {'underground': '地下', 'multi-storey': '立體', 'rooftop': '屋頂'}.get(tags.get('parking'), '')
    add_park({'p': p, 'n': name, 'a': '', 'cap': cap or (int(area / 25) if area else None), 'fee': '收費' if tags.get('fee') == 'yes' else '免費' if tags.get('fee') == 'no' else '', 'kind': kind, 'cust': tags.get('access') == 'customers', 'src': 'osm'})
print('停車場', len(park), dict(ps), collections.Counter(x['src'] for x in park))

# 輸出（精簡陣列格式）
fuel_out = {'note': '全台加油站：台灣中油加油站服務資訊（政府資料開放授權）＋Overture Maps places（CDLA-Permissive-2.0），F14 整理；欄位 [經度,緯度,名稱,地址,品牌,加氣站,營業時間,旗標(1:92 2:95 4:98 8:超柴 16:自助 32:國道)]', 'brands': [], 'items': []}
bi = {}
for x in sorted(fuel, key=lambda z: (z['p'][1], z['p'][0])):
    b = x['b']; bi.setdefault(b, len(bi))
    fuel_out['items'].append([x['p'][0], x['p'][1], x['n'], x['a'], bi[b], 1 if x['k'] == 'lpg' else 0, x.get('h', ''), x.get('f', 0)])
fuel_out['brands'] = list(bi.keys())
park_out = {'note': '全台停車場：臺北市停車管理工程處開放資料、Overture Maps places（CDLA-Permissive-2.0）、OpenStreetMap（ODbL，經 Overture base），F14 整理', 'items': []}
for x in sorted(park, key=lambda z: (z['p'][1], z['p'][0])):
    park_out['items'].append([x['p'][0], x['p'][1], x['n'], x.get('a', ''), x.get('cap') or 0, x.get('fee', ''), x.get('kind', ''), 1 if x.get('cust') else 0])
json.dump(fuel_out, open(os.path.join(OUT, 'fuel.json'), 'w'), ensure_ascii=False, separators=(',', ':'))
json.dump(park_out, open(os.path.join(OUT, 'parking.json'), 'w'), ensure_ascii=False, separators=(',', ':'))
