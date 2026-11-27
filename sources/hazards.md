# 灾害与气候（hazards）

图层：`data/layers/hazards.json`（约 5.2 MB）
脚本：`node pipeline/hazards.mjs`（自动先跑 `pipeline/hazards-fetch.mjs` 的缓存下载；`--no-fetch` 只用本地缓存）
辅助：`pipeline/hazards-nc.mjs`（读 netCDF4/HDF5）、`pipeline/hazards-check.mjs`（典型地点抽查）、`pipeline/hazards-debug.mjs`（JRC 瓦片调试）
额外依赖：`h5wasm@0.7.8` 装在 `raw/hazards/tools`（`npm i --prefix raw/hazards/tools h5wasm@0.7.8`），用于读 ChinaHighPM2.5 的 netCDF4（netcdfjs 只支持 netCDF3）。

## 数据来源

| # | 数据 | 发布方 | 年份 | 许可 | URL |
|---|---|---|---|---|---|
| 1 | ANSS ComCat 地震目录（FDSN event API，CSV），M≥5，bbox 14–56°N、70–138°E，按时段分 10 次请求 | USGS | 1900–2026-11 | 公共领域 | https://earthquake.usgs.gov/fdsnws/event/1/query |
| 2 | Wikidata 地震条目（Q7944 及子类，国家=中国及 15 个邻国）的中文名/时间/坐标，仅用于给 M≥7 点命名 | Wikimedia | 2026-11 抓取 | CC0 | https://query.wikidata.org/ |
| 3 | GEM Global Active Faults（harmonized geojson） | GEM Foundation（Styron & Pagani 2020） | 2019+ | CC BY-SA 4.0 | https://github.com/GEMScienceTools/gem-global-active-faults |
| 4 | IBTrACS v04r01 西北太平洋 WP 全记录 CSV | NOAA NCEI | 1980–2025 季 | 公共领域 | https://www.ncei.noaa.gov/products/international-best-track-archive |
| 5 | WorldClim 2.1 10′：月均温 tavg、月降水 prec、bioclim（BIO1/5/6/12/15） | Fick & Hijmans 2017 | 1970–2000 常年值 | CC BY-SA 4.0 | https://geodata.ucdavis.edu/climate/worldclim/2_1/base/ |
| 6 | Global river flood hazard maps v2.1.2（GloFAS / LISFLOOD-FP），RP100 分级水深（`*_depth_reclass.tif`，3″≈90 m），33 块 10°×10° 瓦片 | EC JRC / Copernicus EMS | README 2026-01 | CC BY 4.0 | https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/CEMS-GLOFAS/flood_hazard/RP100/ |
| 6b | 同上 `Spurious_Depths/` 掩膜（小河道 >10 m 可疑水深 + 2 km 缓冲），与 RP100 同名同网格的 33 块瓦片 | EC JRC / Copernicus EMS | 2025-12 | CC BY 4.0 | https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/CEMS-GLOFAS/flood_hazard/Spurious_Depths/ |
| 7 | ChinaHighPM2.5 年均 1 km（CHAP V4）2013、2021 | Wei Jing 等（Zenodo 10.5281/zenodo.6398971） | 2013 / 2021 | CC BY 4.0 | https://zenodo.org/records/6398971 |
| 8 | Global Landslide Susceptibility Map（1 km，1–5 级） | NASA GSFC（Stanley & Kirschbaum 2017） | 2017（文件 2023-02 版） | NASA 开放数据 | https://gpm.nasa.gov/landslides/data.html |
| 9 | Volcanoes of the World 全新世火山（GeoServer WFS） | Smithsonian GVP | 2026-11 抓取 | 免费使用需引用 | https://volcano.si.edu/ |

## 方法

所有距离在网格的 Albers 等积投影平面上计算（米）。

**地震**：去重后 8,989 次 M≥5 事件，其中 3,684 次震中落在网格内。每格：
`eqCount`（震中在本格）、`eqCount50`（格中心 50 km 内）、`eqMaxMag` / `eqMaxYear`（50 km 内最大震级及年份）、`eqCount7`（100 km 内 M≥7 次数）、
`eqEnergyLog`（Σ10^(1.5M+4.8) J，每次能量平分给震中 50 km 内各格，取 log10）。
县表按“震中所在格的主县（grid.hexes[i].county）”归属计数。点要素：网格内 78 次 M≥7（`kind: earthquake`），时间 ±2 天、距离 ≤400 km 与 Wikidata 匹配，
标签年份与 USGS 年份冲突的丢弃（Wikidata Q5874038 把 2009 年新疆地震的日期写成 1914）；同一 Wikidata 条目被多个事件匹配时，第二个起标“（同期强震）”（如唐山 7.5 与滦县 7.4 同日）。匹配不到的用 “年份 + 震级 + USGS place（英文）” 命名，共 32/78 有中文/英文百科名。
**断层**：GEM 迹线按 2 km 步长采样落格 → `faultKm`、`faultSlipRate`（net_slip_rate 字符串中第一个数，mm/a，取格内最大）、`faultType`（格内最长的 slip_type）、`faultName`。
**断层目录覆盖**：GEM harmonized 在中国只有 HimaTibetMap（73–114°E）、EOS 东南亚（≤29.8°N）、GEM 东北亚（43–54°N、≤113°E）和 Shyu 台湾等区域目录，**没有中国东部目录**——郯庐断裂带、唐山/邢台/海城震区、东北、华东、华南大陆全部缺失（Bird 2003 只有板块边界，GEM Faulted Earth 只有日本/琉球海域，不算覆盖）。
因此新增 `faultCovered`（0/1）：每个区域目录按 0.5° 行记录有断层的格，同一行内间隔 ≤3° 的连续段填满并外扩 1°；覆盖外的格 `faultKm`/`faultSlipRate` 为 null（不是 0）。陆地格 18,493 个中 11,423 个有覆盖。
县 `faultKm` 在县域一半以上面积不在覆盖内时为 null；地级/省级求和同理（单元一半以上面积无县值 → null），所以河北、河南、内蒙古、山东、东北三省、华东华南各省省级值为 null。
`riskQuake` 在覆盖外只用地震目录两项并除以 0.8 归一（华北/山东的地震风险完全来自 USGS 目录）。

**台风**：只取 `TRACK_TYPE=main`、1980 年及以后的 1,448 个风暴。风速优先 `USA_WIND`（JTWC 1 分钟平均，IBTrACS 已插值为 3 小时），缺测用 `WMO_WIND` / `CMA_WIND`，再缺用前后点平均。
路径按 ≤10 km 加密，风速 ≥34 kt 的路径点 100 km 内的格记为一次“影响”（同一风暴只算一次，取其间最大风速）。
`tcPasses`、`tcPassesTyphoon`（≥64 kt）、`tcPerYear`（÷46 年）、`tcMaxWind`（m/s）、`tcMaxName`。登陆点（`kind: typhoon_landfall`，147 个）：每次从海上（land<0.5 的格）进入 land≥0.5 的格，都在前后两个 3 小时路径点之间按 ~2 km 步长插值，取第一个落入陆地格的位置作为登陆点，风速、时间同样线性插值，插值风速 ≥64 kt 才记。同一风暴在台湾、海南、大陆三个陆块各记一次（如威马逊 2014：海南文昌 → 广西防城港），所以先过台湾的风暴不再丢失大陆登陆；`props.landmass` 标出陆块。同一陆块的第二次登陆（如先粤后桂、雷州半岛两次入陆）不另记。

**气候**：WorldClim 10′ 栅格在格中心双线性插值（沿海缺值向外 2 像素取均值；prec 为 Int16，nodata −32768 已屏蔽）。
`tAnn tJan tJul tMaxHot(BIO5) tMinCold(BIO6) precip(BIO12) precipSeason(BIO15) precipSummerShare(4–9 月) aridity(De Martonne P/(T+10)) dryMonths(Gaussen P<2T)`；
`koppen` 按 Köppen–Geiger（Peel 2007 / Beck 2018 规则，C/D 以 0 °C 分界，北半球夏季=4–9 月）由 12 个月 T/P 计算；中文名在 `civ.koppenZh`。

**洪水**：JRC RP100 分级瓦片整幅读入，8×8 像素块（≈720 m）中心落格，统计格内类别 1–4（水深 >0）和 2–4（≥1 m）的像素比例 → `floodFrac100`、`floodDeepFrac100`。255（无淹没/海）计入分母。
落在 JRC `Spurious_Depths` 掩膜内的淹没像素不计为淹没（仍计入分母）；`floodFrac100Unmasked` 保留未掩膜原值，`floodSpuriousFrac` 是被剔除像素占比。掩膜只覆盖小河道（<3,000 km²）的 >10 m 深水，对大江大河冲积平原几乎没影响（淹没比例 >0.5 的陆地格从 1,082 降到 1,081；武汉格掩膜像素为 0）。

**PM2.5**：CHAP 年均 1 km（Uint16×0.1，fill 65535），隔 1 取 1（≈2 km）落格平均 → `pm25_2013`、`pm25_2021`、`pm25Change`。县/市/省表按 population 图层的格人口加权（没有人口时按面积）。

**滑坡**：NASA 1 km 栅格裁 70–138°E、14–56°N，类别 1–5 落在中国陆地格 → `landslideSusc`（均值）、`landslideHighFrac`（≥4 的比例）。

**火山**：GVP 全新世火山中落在网格内且（在中国陆地格或 Country 含 China/Taiwan）的 12 座，`kind: volcano`；`inChina` = Country 为 China/Taiwan（跨境如 China-North Korea 时按格内中国陆地 ≥0.5）。

**地震点 `inChina`**：格内中国陆地 ≥0.95 → 境内（USGS place 只写最近参考城镇，如 1976 龙陵写作“ENE of Bhamo, Myanmar”）；否则 place 以外国国名结尾（非 border region）→ 境外；写明 China/Taiwan/Xizang → 境内；其余按格内中国陆地 ≥0.5。结果 78 点中 59 个境内，2015 尼泊尔两次、1934 比哈尔、缅甸/印度阿萨姆、朝鲜罗津、台湾外海各点为境外。

**综合指数**（0–1，均为本领域的建议值，合并阶段可改）：
- `riskQuake` = 0.5×(eqMaxMag 5→0、8→1) + 0.3×log10(1+eqCount50)/2 + 0.2×slipRate/10
- `riskTyphoon` = 0.6×(年均影响/3) + 0.4×(最大风速 34→140 kt)
- `riskFlood` = floodFrac100/0.5 × min(1, 年降水/200 mm)（压掉极干旱洼地伪影）
- `riskDrought`：De Martonne d≥10 时 (30−d)/20，d<10（沙漠）时 0.5+0.05d —— 半干旱农区最高
- `riskLandslide` = (易发性均值 − 1)/3；`riskDust` = (BW 1 / BS 0.6) × (20 − d)/15（纯气候代理）
- `riskTotal` = 1 − Π(1 − r/2)，`riskMain` = 最大项（< 0.25 记 null）

表格：县级 24 列（`county`），其中 `tAnnPop`/`tJanPop`/`tJulPop`/`tMaxHotPop` 为县内格按 population 图层人口加权的气温（≈城镇/河谷所在处的气候），其他气候列为面积加权，地级 / 省级按县值汇总（计数求和、Max 取最大、其他按面积加权，PM2.5 和 *Pop 列按人口加权）。

## 抽查（格值）

| 地点 | 结果 | 判断 |
|---|---|---|
| 汶川映秀 | eqMaxMag 7.9（2008），50 km 内 25 次 M≥5，滑坡易发 4.8 | ✓ 汶川 Mw7.9 |
| 唐山 | eqMaxMag 7.5（1976）；`faultCovered`=0，`faultKm` null，riskQuake 0.76（只用地震目录） | ✓ |
| 台风登陆 | 147 个：台湾 44、广东 40、福建 27、海南 21、浙江 9、上海 3、香港 2、广西 1；桑美 2006 点在 120.43°E 27.13°N（官方苍南马站，25 km 格落在闽浙交界的福建格） | ✓ 基本合理 |
| 川滇带 | 县内震中数前列为新疆帕米尔（阿克陶 74）、西藏、青海、四川；四川省 303 次、云南 254 次 | ✓ |
| 海口 / 湛江 / 三亚 | 46–47 次台风影响（46 年），最大 71/63/54 m/s；最强登陆：碧利斯 2000（台湾 135 kt）、威马逊 2014（文昌 133 kt）、摩羯 2024（118 kt） | ✓ 威马逊、摩羯与官方记录一致地登陆海南文昌 |
| 上海 | 14 次影响、最大 36 m/s | ✓ 合理 |
| 吐鲁番 | **格值**：高昌区所在格（89.44°E, 42.70°N）7 月均温 33.7 °C、BIO5 41.8 °C，为全国格最高。**县值**：面积加权的高昌区 tJul 只有 25.1 °C（辖区北部含博格达山），县表 tJul 最高是江西樟树 29.5、tMaxHot 最高是沙雅 35.3；人口加权列 `tJulPop` 高昌区 31.1、`tMaxHotPop` 38.7，均为全国县级第一（第二 鄯善） | ✓（格值 / 人口加权县值）；面积加权县值见缺口 |
| 漠河 / 额尔古纳 | 格值 1 月 −28.7 / −29.2 °C，BIO6 −36.5 °C，全国最低；县级 `tJanPop` 最低为漠河市 −28.1 | ✓（10′ 栅格把额尔古纳北部格排在漠河前） |
| 若羌 | 年降水 12 mm，全国最少 | ✓ |
| PM2.5 2021 | 北京 35.1（官方 33）、上海 27.1、深圳 19.8、石家庄 47.1、拉萨 13.8；2013 北京 95.6（官方 89.5） | ✓ |
| 柯本 | 北京 Dwa、上海 Cfa、深圳 Cwa、三亚 Aw、昆明 Cwb、吐鲁番 BWk、拉萨格 ET | 拉萨格见缺口 |

## 《文明》映射建议

- **灾害镜头 disasters**：`riskTotal` 底色 + `riskMain` 图标；每回合触发概率 ∝ 各分项。
  - 地震：`riskQuake`；断层格（`faultKm`>0）损毁区域/奇观；`eqMaxMag` 作为震级抽样上限。
  - 台风：沿海格 `tcPerYear` 为每年期望次数，破坏改良设施但留 +1 食物（降水）。
  - 洪水：仿《文明6》，`floodFrac100` 高的河谷格可泛滥，毁坏改良、留下冲积平原 +1 食物；`floodDeepFrac100` 高的格建设“堤坝”收益大。
  - 干旱：`riskDrought` 降低农场产出；`aridity` < 10 不能建农场（除非有河流/绿洲）。
  - 滑坡：`riskLandslide` 高的山地格修路/铁路成本加倍。
  - 沙尘暴：`riskDust` 源区，冬春向下风向（东/东南）格降宜居度。
  - 火山：12 座全新世火山点（长白山、五大连池、腾冲、大屯…）可作“火山”地貌（肥沃土壤 + 低概率喷发）。
- **气候镜头 climate**：`koppen` 着色，`tJan`/`tJul`/`precip` 作信息栏。EF/ET→雪地/苔原，BW→沙漠，BS→平原（草原），A→雨林，Cfa/Cwa→草地。
- **宜居**：`pm25_2021` > 35 μg/m³（国标二级）−1 宜居，> 75 −2，< 15 +1；`pm25Change` 可作为“环保政策”科技效果展示。

## 已知缺口与局限

- **洪水是“无防洪工程”的模拟淹没**：JRC RP100 不考虑堤防，哈尔滨、武汉、上海、广州等城区格淹没比例 0.8 以上，代表地形意义上的暴露而非实际受灾概率；只含河流洪水，不含风暴潮、城市内涝、山洪。塔里木/罗布泊等内流洼地出现 100% “淹没”，是 DEM 洼地伪影（README 已说明），原始列保留，`riskFlood` 已按降水折减。
- **东部断层缺失**：GEM harmonized 没有中国东部区域目录（见方法），约 110–115°E 以东的大陆（含郯庐断裂带、华北平原、东北、华东、华南）`faultKm`/`faultSlipRate` 为 null、`faultCovered`=0；《文明》“断层格破坏城区/奇观”规则在这些地区无法使用，华北/山东的地震风险只来自 USGS 目录（1668 郯城 M8.5 等历史地震不在目录里，所以郯城格 riskQuake 只有 0.08，明显低估）。中国地震局的全国活动断层图未找到可直接下载的开放矢量版。
- **县/市/省气候列是面积加权**：10′ 栅格按面积平均会被县内高山拉低（高昌区 tJul 25.1 °C、拉萨城关区 10.3 °C），要看城镇气候请用 `tAnnPop`/`tJanPop`/`tJulPop`/`tMaxHotPop`（人口加权）。拉萨城关区人口加权后仍是 9.9 °C，因为城关区基本只占一个格，格中心值本身就被山地拉低。
- **JRC 深水类别**：已应用 Spurious_Depths 掩膜，但它只标记小河道，大河平原上的 >10 m 类别（武汉格约 23% 像素）仍然保留；`floodDeepFrac100` 宜视为地形暴露指标。
- **沙尘暴没有观测数据**：MERRA-2/CAMS 气溶胶需注册账号，未下载；`riskDust` 只是气候代理。
- **干旱**只用常年值干燥度，未用 SPEI / 历史干旱事件。
- **台风**：1980 年前未计（早期风速缺测多）；只用 WP 盆地，孟加拉湾风暴对西藏东南/云南的影响未计；风速是 JTWC 1 分钟平均，比中国气象局 2 分钟平均略大。
- **地震**：ComCat 1900–1970 年间 M5–6 漏记较多，早期定位误差可达数十公里；1900 年前大地震（如 1556 华县、1679 三河平谷、1850 西昌）不在 USGS 目录中，未补。46/78 个 M≥7 点没有百科名（没有中文名的点用 USGS 英文 place）（Wikidata 缺坐标或缺条目，如 1920 海原地震未匹配上），名称用 USGS 英文 place。县内计数按震中所在格的主县归属，小县/城区可能为 0。
- **气候**：10′（≈18 km）栅格在青藏高原取格中心值，河谷城市被周围山地拉低（拉萨格 7 月 9.9 °C，明显低于拉萨河谷市区，柯本被判成 ET）。年代是 1970–2000，不反映近 20 年升温。
- **PM2.5** 最新只用到 2021（Zenodo 公开的年均文件到 2021）；CHAP 覆盖含港澳台；台湾、港澳的县/市表各只有一个汇总单位。
- **地震/台风**列在网格外围（land=0，海或邻国）也有值，作背景显示；滑坡只算中国陆地格。
- 没有找到可直接下载的 Dartmouth Flood Observatory 档案（`floodobservatory.colorado.edu/Archives/FloodArchive.xlsx` 404，站点已改为 wiki），所以没有历史洪水事件点。
- 未收录 GEM 全球地震危险性 PGA 图（需表单下载，CC BY-NC-SA）和 NASA 滑坡事件目录 COOLR（data.nasa.gov 旧接口已失效）。
- 遗留文件：`pipeline/_hazards_probe_tmp.mjs` 是本领域调试时误写出的临时探针（只读一个 JRC 瓦片头信息，无副作用），删除命令被权限拦截，需要人工删除。
