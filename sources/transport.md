# 交通（transport）

图层：`data/layers/transport.json`　脚本：`pipeline/transport-osm.mjs`（OSM 抽取）→ `pipeline/transport.mjs`（建图层）

```
node pipeline/transport-osm.mjs   # 约 2 分钟：读 raw/transport/china-latest.osm.pbf（缺失时自动下载 1.6 GB），写 raw/transport/osm_extract.ndjson
node --max-old-space-size=12000 pipeline/transport.mjs   # 约 25 秒：读缓存，写图层
```

## 数据来源

| # | 数据 | 发布方 | 年份 | URL | 许可 |
|---|---|---|---|---|---|
| 1 | OpenStreetMap 中国全量抽取 `china-261124.osm.pbf`（1.64 GB） | Geofabrik / OSM 贡献者 | 2026-11-24 | https://download.geofabrik.de/asia/china.html | ODbL 1.0 |
| 2 | 2025年民航机场吞吐量排名（xlsx，268 个机场的旅客/货邮/起降） | 中国民用航空局 | 2025 全年 | https://www.caac.gov.cn/XXGK/XXGK/TJSJ/202602/P020260226360830390937.xlsx | 政府公开信息 |
| 3 | OurAirports `airports.csv`（机场坐标、ICAO/IATA） | OurAirports | 2026-11 下载 | https://davidmegginson.github.io/ourairports-data/airports.csv | 公有领域 |
| 4 | Wikidata：中国境内有 ICAO 代码的机场中文标签（SPARQL，310 条） | Wikidata | 2026-11 下载 | https://query.wikidata.org/ | CC0 |
| 5 | 2025年港口货物、集装箱吞吐量（PDF，主要港口） | 交通运输部综合规划司 | 2025 全年 | https://xxgk.mot.gov.cn/jigou/zhghs/202601/t20260130_4199411.html （附件 P020260130498887936897.pdf） | 政府公开信息 |
| 6 | World Port Index（Pub 150）中国 66 个港口坐标/规模 | 美国 NGA，经 RIMES CKAN 镜像 datastore API | 2024-05 镜像 | https://ckan.rimes.int/dataset/maritime-safety-information/resource/23538e38-830f-4df1-b69d-4469fa6ee7af | 美国政府公有领域 |
| 7 | 《中国统计年鉴2025》表16-3 分地区运输线路长度(2024年底)、16-11 分地区客运量(2024)、16-13 分地区货运量(2024) | 国家统计局 | 2024 | https://www.stats.gov.cn/sj/ndsj/2025/html/C16-03.jpg 、C16-11.jpg 、C16-13.jpg | 政府公开信息 |

转录说明：
- 来源 5（PDF，有文字层）逐行转录为 `raw/transport/mot_port_2025.csv`；天津、上海（沿海）、重庆原表只有省行没有“其中”港口行，脚本里各补一个同名港口行（数值 = 省行）。
- 来源 7 年鉴网页版只提供表格图片，逐格转录为 `raw/transport/nbs2025_province_transport.csv`。校验：31 省求和与“全国”行差 ≤4（四舍五入），客运/货运合计与全国差额正好等于“不分地区”（民航 73021 万人、民航+管道 97072 万吨）。

## 方法

### 线路（OSM）
- 抽取：`highway=motorway`（高速公路）、`highway=trunk`（干线公路，多为国道/一级公路）、`railway=rail`（去掉 `service=*` 站线/专用线，以及 usage=industrial/military/tourism/test）、`railway=subway|light_rail`（地铁/轻轨）。
- 高铁判定：`highspeed=yes` 或 `maxspeed ≥ 200`。
- **去重长度**：OSM 里双线铁路每条轨道、分离式高速每个方向都是独立的 way（原始几何总长：高速 405,509 km、高铁 110,964 km）。在 Albers 投影下把线路栅格化到 500 m 细格，按“被经过的细格数 × 0.5 km ÷ (4/π)”估计长度（随机走向直线穿过方格的期望格数为 L·4/π/格宽），平行轨道/对向车道落在同一细格只算一次。
- 校验（全国）：

| 指标 | 本图层（OSM 2026-11） | 统计年鉴 2024 年底 |
|---|---|---|
| 高速公路 | 193,312 km | 190,678 km |
| 铁路（高铁 51,328 + 普速 104,705） | 156,033 km | 162,110 km（营业里程） |
| 地铁/轻轨 | 11,001 km | — |
| 干线公路（trunk） | 265,628 km | 一级公路 144,119 km（口径不同，trunk 含部分二级国道） |

- 每个细格中心用 `raw/boundaries` 县界做点内判断得到县 adcode，汇总为县/地级/省列；落在邻国境内的线路不计入。
- **简化线 `lines`**：按 (类别, 名称) 把首尾相接的 way 拼接成链；按长度从长到短，若与已保留线路在 1 km 格（±1 格）上重叠 ≥80% 则视为另一条轨道/对向车道而丢弃；Douglas–Peucker 简化（高铁 600 m、普铁/高速 900 m 容差），坐标保留 3 位小数；丢弃过短链（高铁 <3 km、高速 <5 km、普铁 <8 km）。共 3,800 余条线，约 1 MB。字段 `{kind:'hsr'|'rail'|'expressway', name, ref?(高速编号), km, coords}`。

### 站点
- 铁路客运站：OSM `railway=station|halt` 节点，去掉地铁/轻轨站、名称含“待建/规划/编组/货场/线路所…”的，按“县+站名”去重，共 10,066 个。
- 高铁/城际站（启发式）：站点 400 m 内有高速轨道且最近轨道就是高速线（或比普速线近/相差 ≤50 m），共约 2,048 个。会把沪宁城际、市域铁路等 `highspeed=yes` 线路上的车站算进去，也可能漏掉北京西这类普速轨道更近的综合大站。

### 机场
- CAAC 268 个机场全部匹配到坐标：名称“城市/机场”先与 OSM 机场（node/way/relation 的 `name`、`iata`、`icao`，剔除 `military=*`）匹配，再用 Wikidata 中文标签、OurAirports keywords；第一阶段要求城市名和机场名都吻合，第二阶段才允许只吻合机场名（且该机场未被别的记录占用）。坐标取 OurAirports（按 ICAO/IATA）。5 个自动匹配不上的机场人工对照 ICAO（乌兰浩特 ZBUL、二连浩特 ZBER、临沧 ZPLC、巴里坤 ZWLK、神农架 ZHSN，依据各自 https://ourairports.com/airports/<ICAO>/ 页面）。匹配明细：`raw/transport/airport_match_report.csv`。
- 港澳台机场（13 个，OurAirports 有定期航班的大/中型机场，剔除空军基地）只给位置，没有吞吐量。

### 港口
- 64 个交通运输部“主要港口”（沿海 24、内河 40；含补出的天津、上海、重庆三行）有 2025 年货物/外贸/集装箱吞吐量。位置：WPI 有该港时用 WPI 坐标；没有时（或 WPI 点不代表主港区时，如宁波舟山、上海、广州）用主港区所在区县质心（`counties.json`），每条在脚本 `PORT_ANCHOR` 里附 zh.wikipedia 港口条目作为依据。海上坐标用 `landHexOfLonLat` 落到最近陆地格。
- 其余 39 个 WPI 港口作为 `harbor` 点（无吞吐量），hex `harbor=1`。

### 派生
- `distHsrStationKm / distAirportKm / distExpresswayKm`：六边形网格多源 BFS 步数 × 25 km。
- `accessIndex`（0–100）：1.0·ln(1+高速) + 1.2·ln(1+高铁) + 0.6·ln(1+普铁) + 0.3·ln(1+干线) + 0.4·ln(1+地铁) + 0.25·ln(1+机场旅客/10万) + 0.25·ln(1+港口货物/100万吨) + 0.5·高铁站数，再归一化。最高格在广州—佛山，其次长沙、南京、成都、武汉。

## 字段
- hex：expresswayKm, hsrKm, railKm, trunkKm, metroKm, railStations, hsrStations, airportPax, airportCargo, airportMovements, portCargo, portTeu, harbor(0–3), distHsrStationKm, distAirportKm, distExpresswayKm, accessIndex
- county：hsrKm, railKm, expresswayKm, trunkKm, metroKm, expresswayDensity, railStations, hsrStations, airportPax2025, airportCargo2025, portCargo2025
- city：同上长度列 + railStations, hsrStations, airports, airportPax2025, airportCargo2025, portCargo2025, portTeu2025
- province：*KmOsm（OSM 汇总）、nbs_*（年鉴 14 列：铁路/内河航道/公路/高速/一级/二级里程，客运量 4 列，货运量 4 列）、airportPax2025, airportCargo2025, portCargoCoastal2025, portCargoInland2025, portTeu2025
- points：airport（281 = 268 民航局 + 13 港澳台），共 2,432 个点、port（64）、harbor（39）、hsr_station（约 2,048）
- lines：hsr / rail / expressway

## 校验（已核对）
- 机场旅客吞吐 2025：上海浦东 8,499 万人次第 1（货邮 409 万吨也第 1），广州白云 8,358 万第 2，北京首都 7,074 万第 3，深圳宝安第 4，成都天府第 5。268 个机场旅客合计 15.29 亿人次，与 CAAC“合计”一致。
- 港口 2025：宁波舟山货物 14.32 亿吨第 1，唐山 8.84 亿吨，上海 8.12 亿吨（沿海）；集装箱上海 5,506 万 TEU 第 1，宁波舟山 4,387 万 TEU 第 2，深圳 3,541 万第 3。
- 上海浦东新区：高速 198 km、地铁 248 km、浦东机场；西藏改则县：无高速/铁路，干线公路约 640 km（G216/G317 等国道）；拉萨市辖区没有机场（贡嘎机场在山南市），与实际相符。

## 《文明》映射建议
- 道路 = expresswayKm>0（高速）、trunkKm>0（普通道路）；铁路 = hsrKm/railKm>0；高铁站格可视为“车站”改良，给移动力/贸易路线加成。
- 港口城区（Harbor）：portCargo ≥ 10,000 万吨（1 亿吨）的港口城市；集装箱 ≥ 1,000 万 TEU 再给“国际港口/贸易枢纽”特色；harbor=1 的 WPI 小港可作普通港口。
- 航空港（Aerodrome）：机场旅客 ≥ 1,000 万人次；≥ 3,000 万人次为枢纽（points 的 `tier`：hub/major/regional/local）。
- 奇观候选（见 `civ.wonders`，按规则计算）：旅客吞吐第一机场（上海浦东）、货物吞吐第一港（宁波舟山港）、集装箱第一港（上海港）。
- accessIndex 可作贸易路线容量或商业中心加成；distHsrStationKm 可作“偏远度”。

## 已知缺口 / 局限
- 香港、澳门、台湾：没有港口/客货运统计（交通运输部、国家统计局不含），港澳台机场只有位置；香港港（集装箱大港）缺失。这些格的 airportPax/airportCargo/airportMovements/portCargo/portTeu/harbor 一律为 null（不是 0）。
- **台湾没有任何路网数据**：Geofabrik 的 china 抽取不含台湾（台湾是单独的 taiwan 抽取，未下载），因此台湾 111 个陆地格的 expresswayKm/hsrKm/railKm/trunkKm/metroKm/railStations/hsrStations/accessIndex 以及三个距离字段全部为 null；省/县表也没有台湾的 OSM 长度列。台湾实际有高铁和约 1,000 km 高速，地图上台湾空白表示“无数据”而非“无路网”。香港有 OSM 线路（china 抽取覆盖香港）。
- distAirportKm 的 BFS 源点含港澳机场（香港国际机场、澳门国际机场），但不含台湾。BFS 在网格上走，可跨海峡（如海南、舟山的距离可能经海面格计算），是网格步数×25 km 的近似。
- 国家统计局 data.stats.gov.cn 接口返回 403（WAF 拦截），改用年鉴网页表格图片转录；年鉴只到 2024 年。
- NGA 官方 msi.nga.mil 下载返回 503，改用 RIMES CKAN 镜像（2024-05 版），镜像中中国只有 66 个港口。
- Overpass API（overpass-api.de）满载 502，改为下载 Geofabrik 全量 PBF 本地解析（无第三方依赖的 PBF 解析器）。
- 交通运输部只发布“主要港口”数据：64 个港口货物合计 14.14 亿吨，占全国 18.34 亿吨的 77%；其余小港只在省合计（province 列）里。
- 宁波舟山港整体计入宁波（北仑）、北部湾港整体计入钦州（WPI Qinzhou）、苏州港计入张家港（WPI）；实际分布在多个港区/城市。
- 高铁/城际站是空间启发式，不是官方名录；OSM 的 `highspeed` 标注不完全一致（如部分 160 km/h 城际铁路标 highspeed=yes）。
- OSM 在西藏等地把部分“高等级公路”标为 motorway：西藏 OSM 高速 1,087 km，而年鉴为 499 km；新疆 OSM 9,424 km vs 年鉴 7,852 km（+20%），河南 9,413 vs 8,962、安徽 6,683 vs 6,153 也偏高。OSM 数据是 2026-11，年鉴是 2024 年底，新建路段 + 部分一级公路/城市快速路被标 motorway，省级一般偏差 ±5–20%，以年鉴 nbs_expresswayKm 为准。
- 高速公路名称/编号来自 OSM `name`/`ref`，同名不同段会拆成多条线；部分线无名称（name=null）。
- 省客/货运量为 2024 年，民航、管道部分在年鉴中“不分地区”。
- 点落格：机场、主要港口和铁路车站先用县界多边形确定所属县（county/city/province 表用它），再把点吸到该县自己主导的最近格（无则同地级市、再同省），以免 hex 级汇总错位（例如北京大兴机场所在格原本是河北固安县主导）。WPI 小港（harbor 点）没有做这一步，仍落在最近陆地格：如 WPI 的 Shekou（蛇口）落在香港离岛区主导的格。
- WPI 数据本身的错误：Chiwan（赤湾，实际在深圳南山）在 WPI 中坐标为 110.03E,19.97N（海口附近）；点保留并加注 props.note，但不计入 harbor 格。
- 三沙/永兴机场（2025 年 5.76 万人次）：永兴岛太小，不在县界多边形和陆地格内，已显式归入西沙区（460301，三沙市政府驻地），并吸到西沙区的格。
