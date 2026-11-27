# chinacivmap

**China as a grand strategy game — a Civ-style map of China built with real public data.**

🌏 Live: **https://chinacivmap.com**

[English](#english) · [中文](#中文)

![National overview](screenshots/overview.png)

---

## English

### What it is

chinacivmap paints mainland China onto ~20,000 pointy-top hexagons (25 km apart, ~541 km² each) and renders them in the visual language of *Civilization*: painted terrain, resources, wonders, city banners, districts and six yields (food, production, gold, science, culture, faith). Nothing is randomly generated — every hex, city and number comes from public statistics, censuses, satellite rasters and open map data.

It is a Chinese counterpart of Andrej Karpathy's [USA Civilization](https://karpathy.ai/usaciv/), and was built with [Claude Code](https://claude.com/claude-code).

| City view (Shanghai) | Province view (Guangdong, gold lens) |
|---|---|
| ![City view](screenshots/city-shanghai.png) | ![Province view](screenshots/province-guangdong.png) |

What you can do on the site:

- Pan / zoom the national map; click a city for its city screen (citizens, districts, economy, workforce), click land for its province.
- Switch lenses (terrain, population, income, education, GDP, energy, hazards, …) or paint any numeric field onto the map.
- Read the six yields as real quantities in the top bar (2025 grain output, secondary-industry value added, R&D spending, …); the points behind the rankings are explained in the Almanac.
- Search cities, counties and provinces (Chinese, pinyin initials or full pinyin), share a view by URL, or export a 1600×900 image.

### Data sources

All numbers are public. Each layer documents its method, vintages, spot checks and known gaps in `sources/*.md`; the site's Almanac (📖 → 数据来源) lists every source with URL and licence (`web/data/sources.json`).

| Domain | Main sources | Vintage |
|---|---|---|
| Population | NBS 2025 Statistical Communiqué; provincial / municipal 2025 statistical communiqués; 7th National Population Census (2020); WorldPop 2020 (spatial weights) | 2025 (structure 2020) |
| Economy (gold) | NBS; provincial statistical yearbooks 2025; provincial / municipal 2025 communiqués | 2025 |
| Livelihood | China Statistical Yearbook 2025; provincial / municipal 2025 communiqués; NBS wage releases; China CDC Weekly (life expectancy) | 2025 (some 2024) |
| Census detail | 7th National Population Census (county / city tables) | 2020 |
| Agriculture (food) | NBS 2025 provincial grain output; FAO GAEZ v4 / IFPRI SPAM 2010 (crop pattern); GLW4 2015 (livestock) | 2025 / 2010 / 2015 |
| Energy & mining (production) | NBS 2024–2025; Global Power Plant Database; OpenStreetMap; USGS; Ministry of Natural Resources | 2024–2025 (plants ~2020) |
| Science | NBS / MOST R&D bulletins; Nature Index; institution lists | 2025–2026 |
| Culture & tourism | Ministry of Culture and Tourism 5A list; National Cultural Heritage Administration; UNESCO; ICH lists | 2025–2026 |
| Religion (faith, hidden by default) | OpenStreetMap / Wikidata sites; published survey shares (CSLS 2010, CFPS 2012, CGSS 2009) | 2026 / 2009–2012 |
| Terrain & hazards | ESA WorldCover 2021; elevation / rivers / lakes (Natural Earth, HydroSHEDS); WorldClim 1970–2000; USGS earthquakes; IBTrACS typhoons; JRC flood maps; PM2.5 | 2021 and as noted |
| Transport | CAAC airport statistics 2025; port statistics; OpenStreetMap road and rail network (2026-11) | 2024–2026 |
| Boundaries | Alibaba DataV.GeoAtlas (province / prefecture / county); Natural Earth v5 (land outside China) | DataV ~2022–2023 |

Administrative names were checked against the Ministry of Civil Affairs 2025 county-level code table. Where a 2025 city figure could not be found in an official communiqué, the value is marked **估算 (estimate)** on the site.

### Map notice

- **This project is a data-visualization demo. The map is not a basis for delimiting national boundaries.**
- Boundaries and administrative divisions use DataV.GeoAtlas data. The South China Sea islands, the ten-dash line (including the segment east of Taiwan), the South China Sea inset, Diaoyu Island and its affiliated islands, Zangnan (southern Tibet) and Aksai Chin follow the layout of the **standard map service of the Ministry of Natural Resources of China** (http://bzdt.ch.mnr.gov.cn/).
- This is a **statistical data visualization (schematic map), not a map product that has passed official map review**; national borders and administrative divisions are subject to the national standard map.
- **Anyone redistributing or modifying this project must make sure their use complies with the laws and regulations of their own jurisdiction.**

### Run locally

Requirements: Node.js 18 or newer. The website itself has no build step and no runtime dependencies.

```bash
git clone https://github.com/wanghao2025100-oss/chinacivmap.git
cd chinacivmap
node serve.mjs 5178        # then open http://localhost:5178
```

Rebuilding the data is optional (the built data is already in `web/data/`). The pipeline downloads raw files into `raw/` (not committed, several GB):

```bash
npm install                          # pipeline-only dependencies
node pipeline/<domain>-fetch*.mjs    # download raw data for a domain (see each script header)
node pipeline/<domain>.mjs           # build data/layers/<domain>.json from the cache
node pipeline/80-civ.mjs && node pipeline/85-advisors.mjs && node pipeline/86-cityview.mjs
node pipeline/90-bundle.mjs && node pipeline/92-sources.mjs
```

`SCHEMA.md` describes the data contract between pipeline and front end.

### Tech stack

- **Front end:** plain HTML, CSS and JavaScript ES modules — no framework, no bundler. The map is drawn with the Canvas 2D API (procedurally painted terrain tiles, banners and overlays). Self-hosted Noto Serif SC subset font.
- **Data pipeline:** Node.js scripts (`pipeline/`), using `shapefile`, `geotiff`, `cheerio`, `papaparse`, `adm-zip`, `pinyin-pro`, `opencc-js`, `subset-font`.
- **Projection & grid:** Albers equal-area conic (25°N / 47°N), axial hex coordinates (`lib/grid.mjs`).
- **Hosting:** any static host (the live site uses Cloudflare Pages).

### Repository size and Git LFS

The repository is about 95 MB, mostly JSON data (`data/` ≈ 47 MB, `web/data/` ≈ 45 MB). The largest single file is about 7.3 MB, well under GitHub's 100 MB per-file limit, so **Git LFS is not needed**.

### License

- **Code:** MIT License (see `LICENSE`).
- **Data:** the files in `data/` and `web/data/` are derived from third-party sources and keep their original licences — e.g. OpenStreetMap data under **ODbL 1.0** (© OpenStreetMap contributors), Wikipedia-derived data under **CC BY-SA 4.0**, WorldPop / ESA WorldCover under **CC BY 4.0**, FAO GAEZ under **CC BY-NC-SA 3.0 IGO**, Natural Earth in the public domain, and Chinese government statistics as public information with attribution. See `web/data/sources.json` for the full list.
- **Font:** Noto Serif SC, SIL Open Font License 1.1 (`web/fonts/LICENSE-OFL.txt`).

### Acknowledgements

- [Andrej Karpathy](https://karpathy.ai/) for [USA Civilization](https://karpathy.ai/usaciv/), which inspired this project. The code and graphics here are an independent implementation; no code or art from the original was copied.
- Everyone who publishes open data: the National Bureau of Statistics of China and provincial / municipal statistics bureaus, OpenStreetMap and Wikipedia contributors, Natural Earth, WorldPop, ESA, FAO, USGS and the other sources listed above.
- Built with [Claude Code](https://claude.com/claude-code).

---

## 中文

### 项目简介

中华文明地图（chinacivmap）把中国大陆切成约两万个尖顶六边形（中心距 25 公里，每格约 541 平方公里），用《文明》的视觉语言来呈现：手绘风格的地形、资源、奇观、城市横幅、城区，以及食物、生产力、金币、科技、文化、信仰六种产出。地图上没有任何随机生成的内容，每一格、每座城市、每个数字都来自公开的统计公报、人口普查、卫星栅格和开放地图数据。

本项目受 Andrej Karpathy 的 [USA Civilization](https://karpathy.ai/usaciv/) 启发，是它的中国版，使用 [Claude Code](https://claude.com/claude-code) 构建。

在线地址：**https://chinacivmap.com**

| 城市视图（上海） | 省视图（广东，金币视角） |
|---|---|
| ![城市视图](screenshots/city-shanghai.png) | ![省视图](screenshots/province-guangdong.png) |

网站上可以：

- 平移、缩放全国地图；点城市打开城市视图（市民、城区、经济、就业），点陆地打开所在省份。
- 切换视角（地形、人口、收入、学历、GDP、能源、灾害……），或把任意数值字段涂到地图上。
- 在顶栏看六项产出对应的真实数量（2025 年粮食产量、第二产业增加值、R&D 经费……）；排行用的「点数」在百科里有说明。
- 搜索城市、区县、省份（支持汉字、拼音首字母、全拼），用链接分享当前视图，或导出 1600×900 图片。

### 数据来源

所有数字都来自公开数据。每个领域的方法、年份、抽查结果和已知缺口写在 `sources/*.md`；网站「百科 → 数据来源」逐条列出每个来源的网址和许可（`web/data/sources.json`）。

| 领域 | 主要来源 | 年份 |
|---|---|---|
| 人口 | 国家统计局 2025 年统计公报；各省、市 2025 年统计公报；第七次全国人口普查（2020）；WorldPop 2020（格内分摊权重） | 2025（结构为 2020） |
| 经济（金币） | 国家统计局；各省 2025 年统计年鉴；各省、市 2025 年统计公报 | 2025 |
| 民生 | 《中国统计年鉴2025》；各省、市 2025 年统计公报；国家统计局工资数据；China CDC Weekly（预期寿命） | 2025（部分 2024） |
| 普查明细 | 第七次全国人口普查分县、分市资料 | 2020 |
| 农业（食物） | 国家统计局 2025 年分省粮食产量；FAO GAEZ v4 / IFPRI SPAM 2010（作物空间格局）；GLW4 2015（牲畜） | 2025 / 2010 / 2015 |
| 能源与矿产（生产力） | 国家统计局 2024–2025；全球电厂数据库；OpenStreetMap；美国地质调查局；自然资源部 | 2024–2025（电厂底表约 2020） |
| 科技 | 国家统计局、科技部 R&D 经费公报；Nature Index；科研机构名录 | 2025–2026 |
| 文化与旅游 | 文化和旅游部 5A 级景区名录；国家文物局；联合国教科文组织；非遗名录 | 2025–2026 |
| 宗教（信仰，默认隐藏） | OpenStreetMap / Wikidata 场所点位；已发表的调查比例（CSLS 2010、CFPS 2012、CGSS 2009） | 2026 / 2009–2012 |
| 地形与灾害 | ESA WorldCover 2021；高程、河流、湖泊（Natural Earth、HydroSHEDS）；WorldClim 1970–2000；USGS 地震；IBTrACS 台风；JRC 洪水；PM2.5 | 2021 及各自年份 |
| 交通 | 民航局 2025 年机场统计；港口统计；OpenStreetMap 路网（2026-11） | 2024–2026 |
| 边界 | 阿里云 DataV.GeoAtlas（省 / 地 / 县三级）；Natural Earth v5（境外陆地） | DataV 约 2022–2023 |

行政区划名称已按民政部 2025 年县以上行政区划代码表核对。2025 年城市人口查不到官方公报值的，网站上标注「估算」。

### 地图说明

- **本项目为数据可视化演示，地图不作为国界划定依据。**
- 国界与行政区划采用 DataV.GeoAtlas 边界数据；南海诸岛、十段线（含台湾岛以东一段）、南海诸岛附图、钓鱼岛及其附属岛屿、藏南、阿克赛钦的表示，参照**自然资源部标准地图服务**（http://bzdt.ch.mnr.gov.cn/）的版式。
- 本图为**统计数据可视化示意图，非地图审核成品**，国界线与行政区划以国家标准地图为准。
- **使用者如需二次分发或修改，须自行确保符合所在地法律法规。**

### 本地运行

需要 Node.js 18 或更新版本。网站本身不需要构建，也没有运行时依赖。

```bash
git clone https://github.com/wanghao2025100-oss/chinacivmap.git
cd chinacivmap
node serve.mjs 5178        # 然后打开 http://localhost:5178
```

重建数据是可选的（构建好的数据已在 `web/data/`）。数据管线会把原始文件下载到 `raw/`（不提交，体积为 GB 级）：

```bash
npm install                          # 仅数据管线需要
node pipeline/<领域>-fetch*.mjs       # 下载某个领域的原始数据（见各脚本开头说明）
node pipeline/<领域>.mjs              # 由缓存生成 data/layers/<领域>.json
node pipeline/80-civ.mjs && node pipeline/85-advisors.mjs && node pipeline/86-cityview.mjs
node pipeline/90-bundle.mjs && node pipeline/92-sources.mjs
```

`SCHEMA.md` 是数据管线与前端之间的数据约定。

### 技术栈

- **前端**：原生 HTML、CSS、JavaScript ES 模块，不用框架、不用打包工具。地图用 Canvas 2D 绘制（程序化手绘地块、城市横幅、叠加层）。自托管 Noto Serif SC 子集字体。
- **数据管线**：Node.js 脚本（`pipeline/`），用到 `shapefile`、`geotiff`、`cheerio`、`papaparse`、`adm-zip`、`pinyin-pro`、`opencc-js`、`subset-font`。
- **投影与网格**：Albers 等积圆锥投影（标准纬线 25°N / 47°N），轴向六边形坐标（`lib/grid.mjs`）。
- **部署**：任意静态托管均可（线上站点使用 Cloudflare Pages）。

### 仓库体积与 Git LFS

仓库约 95 MB，主要是 JSON 数据（`data/` 约 47 MB，`web/data/` 约 45 MB）。最大的单个文件约 7.3 MB，远低于 GitHub 单文件 100 MB 的上限，**不需要 Git LFS**。

### 许可

- **代码**：MIT 许可（见 `LICENSE`）。
- **数据**：`data/` 与 `web/data/` 中的数据派生自第三方来源，沿用各自原许可，例如 OpenStreetMap 数据为 **ODbL 1.0**（© OpenStreetMap 贡献者），维基百科派生数据为 **CC BY-SA 4.0**，WorldPop / ESA WorldCover 为 **CC BY 4.0**，FAO GAEZ 为 **CC BY-NC-SA 3.0 IGO**，Natural Earth 为公有领域，中国政府统计数据为注明出处的公开信息。完整列表见 `web/data/sources.json`。
- **字体**：Noto Serif SC，SIL Open Font License 1.1（`web/fonts/LICENSE-OFL.txt`）。

### 致谢

- 感谢 [Andrej Karpathy](https://karpathy.ai/) 的 [USA Civilization](https://karpathy.ai/usaciv/)，本项目的灵感来源。本项目代码与图形为独立实现，未复制原作代码或美术素材。
- 感谢所有公开数据的发布者：国家统计局及各省、市统计局，OpenStreetMap 与维基百科贡献者，Natural Earth、WorldPop、ESA、FAO、USGS 等。
- 使用 [Claude Code](https://claude.com/claude-code) 构建。
