# 中国文明地图 · 数据约定

把中国真实公开数据统一到一张 25 km 六边形网格上，再翻译成《文明》式的游戏语言。

## 目录

```
chinaciv/
  lib/grid.mjs           共享网格工具（投影、经纬度→hex、县值摊分、写图层）—— 只读，不要改
  pipeline/00-boundaries.mjs, 01-grid.mjs   地基（已完成）
  pipeline/<domain>.mjs  每个数据领域一个（或几个）脚本，可重复运行，带下载缓存
  raw/<domain>/          原始下载（已 gitignore），每个领域只写自己的子目录
  data/grid.json         网格：hexes[i] = {q, r, lon, lat, land(0..1), county, city, prov, coast}
  data/counties.json     县级单位：byAdcode[adcode] = {name, city, cityName, prov, provName, lon, lat, areaKm2, hexes:[{hex,w}]}
                         cities[adcode] = {name, prov, provName, kind: prefecture|municipality|direct-county|province}
  data/layers/<id>.json  每个领域的输出图层（格式见下）
  sources/<id>.md        每个领域的数据说明：来源、年份、处理方法、已知缺口
```

## 网格要点

- 投影：Albers 等积圆锥（25°N/47°N，中央经线 105°E）；尖顶六边形，中心距 25 km，每格约 541 km²。
- `hexes` 数组下标就是 hex id。共 20,556 格，其中 18,493 格有中国陆地（`land > 0`）；`land === 0` 是陆地外围 2 圈（可能是海，也可能是邻国陆地）——由地形图层判定。
- 南海诸岛（三沙市）不在主网格里（`offGrid`），只保留在县表中。
- 台湾省只有一个省级单位（adcode 710000，`noStats: true`），大陆统计数据普遍不含台湾、香港、澳门；遇到没有数据的地方就填 `null`，**不要编造**。
- 县级单位 2,875 个（区/县/县级市/旗等），地级单位 370 个（地级市、自治州、盟、直辖市整体、省直辖县级单位、港澳台）。
- 常用函数（`import {...} from '../lib/grid.mjs'`）：
  - `loadGrid()`, `loadCounties()`
  - `hexOfLonLat(lon, lat)` → hex 下标或 -1；`landHexOfLonLat(lon, lat)` → 最近的陆地 hex（港口、海上设施用）
  - `allocateCountyValues({adcode: value}, weightsByHex?)` → 按面积（或按权重，如人口）摊到 hex 的 Float64Array
  - `neighbors(i)`, `writeLayer(id, obj)`, `roundArr(arr, digits)`
- 行政区划代码以 DataV 边界（约 2022–2023 版）为准。统计数据里的名字/代码如果对不上（撤县设区、合并），在脚本里写清楚映射，不要静默丢弃；对不上的列在 sources/<id>.md 的「缺口」里。

## 图层文件格式 `data/layers/<id>.json`

```jsonc
{
  "id": "population",
  "title": "人口",
  "year": "2020",                       // 主要数据年份
  "sources": [ { "name": "WorldPop 2020 China 1km", "publisher": "WorldPop", "url": "https://...", "license": "CC BY 4.0", "retrieved": "2026-11-26" } ],
  "hex": {                              // 每格数值，数组长度 == grid.count，没有数据为 null
    "pop": { "label": "人口", "unit": "人", "desc": "…", "values": [ … ] }
  },
  "county": {                           // 县级表格列（探索器用），key = 县级 adcode
    "pop2020": { "label": "七普常住人口", "unit": "人", "values": { "110101": 708829 } }
  },
  "city": {                             // 地级表格列，key = 地级 adcode（直辖市用省 adcode，如 110000）
    "gdp2024": { "label": "地区生产总值", "unit": "亿元", "values": { "440300": 36801.87 } }
  },
  "province": { "...": { "label": "...", "unit": "...", "values": { "440000": 1 } } },
  "points": [                           // 点要素（可选）
    { "kind": "power_plant", "name": "三峡水电站", "lon": 111.0, "lat": 30.8, "hex": 1234, "props": { "capacityMW": 22500, "fuel": "hydro" } }
  ],
  "civ": { … }                          // 可选：本领域对《文明》映射的建议（见下）
}
```

- 数值用 `roundArr` 保留 3–4 位有效数字以控制体积；单个图层文件尽量 < 5 MB。
- 字段名用英文 camelCase，`label` 用中文。
- 每个列都要能追溯到 `sources` 里的某一条；同一图层有多个来源时在列的 `desc` 里写明来自哪个。

## 《文明》映射（总体口径，由最后的合并阶段统一计算，各领域只需提供原始量 + 建议）

| 文明概念 | 真实数据 |
|---|---|
| 金币 Gold | GDP |
| 食物 Food | 农业产出（粮食、肉、水产）/ 耕地 |
| 生产力 Production | 工业增加值、发电量、矿产 |
| 科技 Science | 研发经费、高校、科研机构、专利 |
| 文化 Culture | 世界遗产、文物保护单位、博物馆、历史文化名城 |
| 信仰 Faith | 宗教场所 |
| 宜居 Amenity | 收入、医疗、空气质量、公园 |
| 地形 | 海拔 + 坡度 + 土地覆盖 + 气候 → 平原/草原/沙漠/冻土/雪地/丘陵/山脉/海岸/海洋/湖泊，地貌 森林/雨林/沼泽/冲积平原 |
| 资源 | 煤、石油、天然气、铁、铝、铜、稀土、铀…；稻米、小麦、茶、棉、牛羊、鱼… |
| 城区 District | 城市真实产业特色（学院、工业区、港口、商业中心、剧院广场、圣地、航空港…） |
| 市民 Citizens | 当地真实劳动力结构（行业/职业构成） |
| 奇观 Wonders | 按公开规则排名选出：如 5A 景区/世界遗产按游客量、高校按研发经费、工程按规模 |

## 规则

1. **所有数值必须来自下载的文件或公开接口**，不能凭记忆填数。人工整理的名单（如城市别称、产业特色）每一条都要附来源 URL。
2. 每个领域只写自己的文件：`pipeline/<domain>*.mjs`、`raw/<domain>/`、`data/layers/<domain>*.json`、`sources/<domain>*.md`。不要改 `lib/`、`data/grid.json`、`data/counties.json` 或别的领域的文件。
3. 不要运行 `npm install` 修改 chinaciv/package.json。已装：d3-geo, pngjs, geotiff, papaparse, shapefile, adm-zip, fast-xml-parser, netcdfjs, xlsx, cheerio, iconv-lite。系统有 unzip/tar/gzip，没有 Python。确实需要别的包时，装到 `raw/<domain>/tools`（`npm i --prefix raw/<domain>/tools <pkg>`），并在 sources/<id>.md 里注明。
4. 礼貌访问：串行请求、加间隔与重试、缓存到 raw/。Overpass API 是共享资源，多个领域都会用：每次查询前 sleep ≥ 2 s，遇 429/504 退避重试，按省或分块查询。Wikidata SPARQL 带 User-Agent `chinaciv-research/0.1`。
5. 不收录军事设施。
6. 单个原始下载尽量 < 2 GB；能用低分辨率版本就别下高分辨率。
