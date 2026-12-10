import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseXML, rootContent } from '../public/js/core/xml.js';
import { normalizeVDs, normalizeETag, normalizeCCTV } from '../public/js/core/normalize.js';
import { parseCSV, normalizeCameraRecords } from '../lib/cameras.js';
import { HistoryStore } from '../lib/history.js';

const VD_XML = `<?xml version="1.0" encoding="utf-8"?>
<VDList xmlns="http://traffic.transportdata.tw/standard/traffic/schema/">
  <UpdateTime>2026-12-10T22:00:00+08:00</UpdateTime>
  <VDs>
    <VD>
      <VDID>VD-N1-N-90.010-M-LOOP</VDID>
      <BiDirectional>0</BiDirectional>
      <DetectionLinks><DetectionLink><LinkID>0000100090010N</LinkID><Bearing>N</Bearing><RoadDirection>N</RoadDirection><LaneNum>3</LaneNum></DetectionLink></DetectionLinks>
      <PositionLon>120.98</PositionLon><PositionLat>24.80</PositionLat>
      <RoadName>國道1號</RoadName><LocationMile>90K+010</LocationMile>
    </VD>
  </VDs>
</VDList>`;
const LIVE_XML = `<VDLiveList><VDLives><VDLive><VDID>VD-N1-N-90.010-M-LOOP</VDID>
  <LinkFlows><LinkFlow><LinkID>0000100090010N</LinkID><Lanes>
    <Lane><LaneID>0</LaneID><LaneType>1</LaneType><Speed>88</Speed><Occupancy>7</Occupancy></Lane>
    <Lane><LaneID>1</LaneID><LaneType>1</LaneType><Speed>72</Speed><Occupancy>9</Occupancy></Lane>
    <Lane><LaneID>2</LaneID><LaneType>1</LaneType><Speed>-99</Speed><Occupancy>0</Occupancy></Lane>
  </Lanes></LinkFlow></LinkFlows><Status>0</Status><DataCollectTime>2026-12-10T22:00:00+08:00</DataCollectTime>
</VDLive></VDLives></VDLiveList>`;

test('XML（MOTC 2.0）→ VD 各車道車速', () => {
  const vds = normalizeVDs(rootContent(parseXML(VD_XML)), rootContent(parseXML(LIVE_XML)), 'freeway');
  assert.equal(vds.length, 1);
  const v = vds[0];
  assert.equal(v.road, '國道1號');
  assert.equal(v.links[0].bearing, 0);
  assert.deepEqual(v.links[0].lanes.map((l) => [l.lane, l.speed]), [[0, 88], [1, 72], [2, -99]]);
});

test('XML 單一子元素的複數容器仍為陣列', () => {
  const j = rootContent(parseXML('<CCTVList><CCTVs><CCTV><CCTVID>C1</CCTVID><PositionLon>121.1</PositionLon><PositionLat>25.0</PositionLat><VideoStreamURL>https://x/y</VideoStreamURL><RoadDirection>S</RoadDirection></CCTV></CCTVs></CCTVList>'));
  const c = normalizeCCTV(j);
  assert.equal(c.length, 1);
  assert.equal(c[0].dir, 180);
  assert.equal(c[0].stream, 'https://x/y');
});

test('ETC 門架旅行時間（小客車）', () => {
  const g = rootContent(parseXML('<ETagList><ETags><ETag><ETagGantryID>01F0880N</ETagGantryID><PositionLon>120.9</PositionLon><PositionLat>24.7</PositionLat></ETag><ETag><ETagGantryID>01F0928N</ETagGantryID><PositionLon>121.0</PositionLon><PositionLat>24.8</PositionLat></ETag></ETags></ETagList>'));
  const live = rootContent(parseXML('<ETagPairLiveList><ETagPairLives><ETagPairLive><ETagPairID>01F0880N-01F0928N</ETagPairID><Flows><Flow><VehicleType>31</VehicleType><TravelTime>300</TravelTime><SpaceMeanSpeed>58</SpaceMeanSpeed></Flow><Flow><VehicleType>42</VehicleType><TravelTime>400</TravelTime><SpaceMeanSpeed>45</SpaceMeanSpeed></Flow></Flows></ETagPairLive></ETagPairLives></ETagPairLiveList>'));
  const e = normalizeETag(g, null, live);
  assert.equal(e.length, 1);
  assert.equal(e[0].speed, 58);
  assert.equal(e[0].travelTime, 300);
});

test('測速照相 CSV（警政署欄位）', () => {
  const rows = parseCSV('﻿CityName,Address,Longitude,Latitude,direct,limit\r\n臺中市,"中清路,某段",120.65,24.18,南向北,60\r\n');
  const c = normalizeCameraRecords(rows);
  assert.equal(c.length, 1);
  assert.equal(c[0].limit, 60);
  assert.equal(c[0].dir, 0);
  assert.equal(c[0].text, '中清路,某段');
});

test('歷史路況：同星期同時段平均並可存檔讀回', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'f14-'));
  try {
    const file = join(dir, 'history.json');
    const h = new HistoryStore(file);
    // 2026-12-13（日）17:10 台北時間
    const t = Date.UTC(2026, 11, 13, 9, 10);
    for (const s of [40, 50, 60]) h.record('VD-A#0', s, t);
    assert.deepEqual(h.ahead('VD-A#0', t, 2), [50, null]);
    await h.save();
    const h2 = await new HistoryStore(file).load();
    assert.deepEqual(h2.ahead('VD-A#0', t + 7 * 86400_000, 1), [50]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('測速速限：只取汽車（小型車）速限', async () => {
  const { carSpeedLimit } = await import('../lib/cameras.js');
  assert.equal(carSpeedLimit('110'), 110);
  assert.equal(carSpeedLimit('小型車110/大型車90'), 110);
  assert.equal(carSpeedLimit('大型車90 小客車100'), 100);
  assert.equal(carSpeedLimit('大型車 80、 100'), 100);
  assert.equal(carSpeedLimit('機車50 汽車60'), 60);
  assert.equal(carSpeedLimit(''), null);
});
