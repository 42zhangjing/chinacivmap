# 信仰（religion）

图层：`data/layers/religion.json`（主图层，约 2.3 MB）、`data/layers/religion_sites.json`（全部 3.5 万个场所点，按需加载）
对应《文明》：**信仰 Faith** 产出、**圣地 Holy Site** 区域、宗教视角（lens）、宗教类奇观。

## 运行

```
node pipeline/religion-osm.mjs          # 解析中国 OSM PBF → raw/religion/osm_worship.ndjson（约 1 分钟）
node pipeline/religion-fetch-osm.mjs    # Overpass 下载台湾省 4 个 3°×3° 块 → raw/religion/osm/*.tsv（已缓存则跳过）
node pipeline/religion-fetch-wiki.mjs   # Wikidata SPARQL + 维基百科名录/坐标 + 白皮书 → raw/religion/wikidata/, raw/religion/wiki/
node pipeline/religion.mjs              # 合并 → data/layers/religion.json, religion_sites.json（约 40 秒）
```

`religion.mjs` 只读缓存，可反复运行。它另外**只读**两份别处的文件：`raw/boundaries/*.json`（县级多边形，用于点落县）和 `data/layers/population.json`（hex 人口与县人口，用于信众估计和每万人场所数）。

## 数据来源

| # | 来源 | 发布方 | URL | 许可 | 年份 |
|---|---|---|---|---|---|
| 1 | OpenStreetMap 中国全量提取 `china-261124.osm.pbf`（大陆 + 港澳） | Geofabrik / OSM 贡献者 | https://download.geofabrik.de/asia/china/ | ODbL 1.0 | 2026-11-24 快照 |
| 2 | OSM Overpass API（台湾省；Geofabrik 的 china 提取不含台湾） | maps.mail.ru 镜像、overpass-api.de | https://maps.mail.ru/osm/tools/overpass/api/interpreter | ODbL 1.0 | 2026-11-26 查询 |
| 3 | Wikidata 宗教建筑：Buddhist temple Q5393308、Tibetan Buddhist monastery Q54074585、vihāra Q844619、Taoist temple Q1151612、Chinese temple Q2680845、temple of Confucius Q618618、mosque Q32815、church building Q16970、cathedral Q2977、Catholic cathedral Q56242215（含直接子类），限 P17=中华人民共和国（Q148），需有 P625 坐标；同时取 sitelinks 数、P1435 遗产级别 | Wikimedia | https://query.wikidata.org/ | CC0 | 2026-11-26 查询 |
| 4 | 汉族地区佛教全国重点寺院（1983 年国务院批转，142 座） | 中文维基百科 | https://zh.wikipedia.org/wiki/汉族地区佛教全国重点寺院 | CC BY-SA 4.0 | 1983 名录 |
| 5 | 道教全国重点宫观（1983 年，21 处） | 中文维基百科 | https://zh.wikipedia.org/wiki/道教全国重点宫观 | CC BY-SA 4.0 | 1983 名录 |
| 6 | 四大佛教名山 / 四大道教名山（「道教名山」条目）/ 五岳 / 冈仁波齐峰、梅里雪山、阿尼玛卿山 各条目的坐标，缺坐标时用 Wikidata P625 补 | 中文维基百科 + Wikidata | https://zh.wikipedia.org/wiki/四大佛教名山 、 https://zh.wikipedia.org/wiki/道教名山 、 https://zh.wikipedia.org/wiki/五岳 | CC BY-SA 4.0 / CC0 | — |
| 7 | 按省宗教构成表（Religion in China 条目“by province”表；**调查估计值**）：祖先崇拜来自中国精神生活调查 CSLS 2010（Wang Xiuhua 2015 转引）；佛教、基督教来自中国家庭追踪调查 CFPS 2012（Gai & Gao 2016 转引），个别省的基督教为 CGSS 2009；伊斯兰教来自杨宗德 2010《中国当前穆斯林人口研究》（按传统信仰伊斯兰教民族的人口推算，Min Junqing 2013 转引）；西藏佛教“约 80%”出自美国国务院 2012 年宗教自由报告的引述 | 英文维基百科（脚注逐格保留在 `province.surveyNotes`） | https://en.wikipedia.org/wiki/Religion_in_China | CC BY-SA 4.0 | 2009–2012 |
| 8 | 国务院新闻办《中国保障宗教信仰自由的政策和实践》白皮书：依法登记的宗教活动场所 14.4 万处，其中佛教寺院约 3.35 万（汉传 2.8 万余、藏传 3800 余、南传 1700 余）、道教宫观 9000 余、清真寺 3.5 万余、天主教堂点 6000 余、基督教堂点约 6 万（脚本会核对原文里确有这些字样） | 国务院新闻办公室 / 中国政府网 | https://www.gov.cn/zhengce/2018-04/03/content_5279419.htm | 政府公开信息 | 2018 |

## 处理方法

1. **OSM 抽取**：选取 `amenity=place_of_worship`、`amenity=monastery`，以及 `building=temple|mosque|church|cathedral|chapel|monastery|shrine` 的节点和 way（way 的中心取前 64 个节点坐标的均值）。中国 PBF 里没有带这些标签的 relation。共 12,453 个节点、6,627 个 way；台湾另从 Overpass 下载。
2. **去重与清洗**：只有 `building=*`、没有 `amenity` 的要素，如果 150 m 内已有场所，就当作同一寺院里的殿堂丢弃（约 2,200 个）。带 `amenity` 的要素若 150 m 内已有**同名**场所（常见于同一寺院的 node 与 way 都标了 amenity），也合并为一处（272 个）。名称明显不是宗教场所的（幼儿园、公司、婚礼中心、牌坊、墓等）剔除（89 个）。
3. **传统分类**：分为 10 类：汉传/未注明佛教、藏传（含苯教）、南传、道教、民间信仰·儒·祖先祠庙、伊斯兰教、天主教、基督教新教/东正教等、其他、未判别。
   - 优先用 `religion` 和 `denomination` 标签。
   - 没有标签时，按繁简体和英文名称关键词判别：清真/礼拜寺→伊斯兰教；天主/圣母→天主教；教堂/福音/church→基督教；藏文字符、gompa→藏传；天后/妈祖/关帝/城隍/土地/祠/北帝→民间；寺/庵/禅/佛→佛教；观/宫/道院→道教；其余的庙/殿/堂/temple→民间。
   - **藏区规则**：西藏自治区，以及县表中名称含“藏族”的自治州和自治县（阿坝、甘孜、迪庆、甘南、海北、黄南、海南、果洛、玉树、海西、天祝、木里）里，标为 `buddhist` 但没有注明宗派的场所，改归藏传佛教（1,174 处）。该规则对 OSM、Wikidata 及两者合并的场所一律适用（Wikidata 的 Buddhist temple 类本身不区分宗派，布达拉宫、大昭寺即属此类）。藏区少数 OSM 标 `denomination=theravada` 的场所属误标，也改归藏传（7 处；南传佛教只在云南傣族等地区）。
4. **Wikidata 合并**：一个条目满足以下任一条件，就和已有的 OSM 场所合并，不重复计数：
   - OSM 要素的 `wikidata` 标签等于该条目；
   - 300 m 内有传统相容的 OSM 场所；
   - 3 km 内有核心名相同的 OSM 场所。

   其余 Wikidata 条目作为新场所加入。Wikidata 共 4,528 个条目，与 OSM 合并约 1,800 个。
5. **落点**：先用 DataV 县级多边形做平面射线法判点。DataV 有些多边形的环向和 d3 球面约定相反，用 `d3.geoContains` 会把它当成补集，所以不用。港澳不在县表里，落在港澳 hex 且在其范围框内的点，按 hex 归属。hex 用 `hexOfLonLat`，海上的点用 `landHexOfLonLat`。落在国界外的点丢弃（约 350 个，主要是边境附近的邻国寺院）。
6. **名录定位**：坐标依次取中文维基条目坐标、Wikidata P625、OSM 唯一同名场所。汉传 142 座定位 141 座（名录原文“国清寺（包括智者塔院）”“广教寺（大圣寺）”里的附属/别名链接不单列）。道教 21 处合成 19 个点：华山的玉泉院、镇岳宫、东道院没有独立条目，用华山代表；“常道观（包括天师洞）”的两个链接指向同一条目，合为一处；武当山、青城山用下属宫观。名录导航框只收有链接的条目，**泰山碧霞祠**和**青城山祖师殿**没有链接，脚本核对名录原文确有这两条后单独补入；两者在 zhwiki、Wikidata、OSM 中都找不到坐标，分别用 zhwiki「泰山」坐标（碧霞祠在岱顶）和同山天师洞的 Wikidata 坐标近似（`located` 字段注明 approx）。名山点位：青城山 zhwiki 坐标落在汶川县一侧，改用前山常道观/天师洞（都江堰市）坐标；梅里雪山主峰在滇藏界上、会落到西藏左贡县，改用德钦县飞来寺（OSM w740111694）。齐云山的条目和 Wikidata 都没有坐标，用休宁县中心点近似。仍未定位：宾川县鸡足山铜瓦殿。
7. **指标**：
   - `faithScore`：每处场所 1 分；Wikidata 上有 ≥3 个语言版本的知名场所 +2；全国重点寺院或宫观 +5；名山所在格 +10，相邻格 +3。
   - `faithIndex`：log(1+faithScore) 按陆地格 99 分位归一到 0–100。
   - `believersEst`（及 `buddhistEst`、`christianEst`、`muslimEst`）：格人口 × 所在省调查比例。原表写“<0.2%”的按 0.1% 计，写“–”（无数据）的按 0 计。
   - `faithBlend`：max(faithIndex, 0.5×faithIndex + 0.5×信众指数)。信众只用来抬升，不会压低场所指数，原因见“缺口”第 2 条。
   - `dominant`：格内场所数最多的传统，不计未判别。
   - `holySite`：3 = 名山；2 = 有全国重点寺院或宫观；1 = 信仰分居陆地格前 1%。
8. **点要素**（`points`）：
   - `holy_mountain` 16 个；
   - `key_temple` 141 个（汉传佛教全国重点寺院，142 座中铜瓦殿未定位）；
   - `key_taoist` 19 个（21 处，华山三处合一）；
   - `notable_site` 约 830 个（Wikidata sitelinks≥3）。

   每个点都带 `props.source`（条目 URL）。全部场所放在 `religion_sites.json` 的 `pointRows`，列为 `[lon, lat, traditionIndex, hex, name, wikidata, osmId|'wd']`。

## 《文明》映射建议

- **信仰产出**：用 `faithBlend`。只用 `faithScore` 会严重低估穆斯林地区，同时高估台湾（见“缺口”）。
- **圣地区域**：`holySite≥2` 的格优先放置圣地；名山格（3）给相邻加成。城市的圣地等级取辖区内 `holySite` 的最大值。
- **宗教视角**：`dominant` 着色，`sites` 或 `faithIndex` 调透明度。省份表里的 `surveyBuddhism/Christianity/Islam/Ancestor` 是另一种口径的宗教构成。
- **奇观**：按 Wikidata sitelinks 排名前 15（`civ.wonders`），依次为：
  - 布达拉宫、少林寺、西安清真大寺、大昭寺、悬空寺；
  - 牛街礼拜寺、艾提尕尔清真寺、哲蚌寺、怀圣寺、大三巴牌坊；
  - 曲阜孔庙、白马寺、桑耶寺、扎什伦布寺、雍和宫。

  sitelinks 是公开、可复现的“世界知名度”代理指标。“孔庙”“文庙”“清真寺”这类通名会在前面加县名显示（Wikidata 标签原为“孔庙”，Q339822）。大三巴牌坊是圣保禄教堂遗址、已非活动场所，按规则保留并标 `ruin: true`，游戏中可作文化奇观而非信仰奇观。
- **宗教“创始”**：四大佛教名山和四大道教名山可以作为佛教、道教的“圣城”候选。藏传佛教以拉萨（大昭寺、布达拉宫）为圣城，伊斯兰教以喀什（艾提尕尔）或临夏为圣城。

## 已知缺口与偏差（务必读）

1. **OSM 在中国大陆的覆盖率很低，而且很不均匀**。大陆 OSM+Wikidata 合计约 1.9 万处，只有登记数 14.4 万的 **13%**。分传统看（`civ.coverage`）：
   - 佛教约 33%；道教约 18%；天主教约 6%；
   - 伊斯兰教约 **3.5%**（新疆只有约 75 处，实际清真寺数以万计）；基督教约 **1.5%**（家庭聚会点几乎没有）；
   - 南传佛教约 22%。

   覆盖偏向一线城市、旅游区和外国游客常去的地方。例如上海 OSM 的教堂多于佛寺，所以上海的 `dominant` 显示“基督教”，这反映的是制图者偏好，不是信众构成。
2. **藏传佛教反而“超额”**（约为白皮书 3800 座的 141%）。原因有三：Wikidata 从藏学数据集中批量导入了大量寺院（含已毁、未登记的小寺、修行洞）；OSM 在藏区把玛尼堆、佛塔、小型拉康也标为 place_of_worship；另有部分 OSM 与 Wikidata 重复，坐标偏差超过 3 km 或名称写法不同，没能合并。全国范围内按“同名 + 约 200 m”粗检仍有约 60 对疑似重复（多为 OSM 与 Wikidata 的同名点，或同名但相距 150–200 m 的要素）。所以藏区的 `sites` 应理解为“宗教点”，而不是“登记寺院”。
3. **台湾近乎完整**：OSM 台湾约 1.5 万处，比大陆总和还多。台湾、香港（约 1,300 处）、澳门没有省级调查数据，`believersEst` 为 null，`faithBlend` 只用场所指数。在游戏里建议对台湾做上限处理，或单独归一。
4. **省级调查是估计值**，来自不同年份、不同口径的抽样调查，只体现省际差异，省内按人口分配。
   - 部分格缺失（“–”）：天津、海南的佛教，以及西部若干省的祖先崇拜。
   - 青海、宁夏、新疆的佛教为空，所以这些地方的佛教信众估计为 0。青海藏区明显被低估，这正是 `faithBlend` 设计成只抬升、不压低的原因。
   - 西藏的祖先崇拜比例 19.4% 照原表收录。
   - 民间信仰没有可靠的省级比例（CSLS 只有祖先崇拜），不计入信众。
5. **关键词分类有误判**：例如“宫”在台湾多为妈祖或王爷庙，却被归为道教。仍有约 2,600 处大陆场所无法判别，绝大多数是没有名字的 OSM 点，被计入 `sites` 和 `faithScore`，但不参与 `dominant`。
6. **Overpass 镜像**：公共 Overpass 服务器经常满载（overpass-api.de 返回 502/504，kumi.systems 超时），脚本会在 3 个镜像间轮换并退避重试。台湾 4 个块（21_117、21_120、24_120、24_123）已全部取得。`raw/religion/osm/` 里另有几个早期误下的大陆南部和东南亚块（`tile_15_108`、`tile_18_*`），构建时已按台湾范围框（21.5–26.5°N，118–124°E）和县多边形过滤，不会被使用。
   - 省级比例用于县级时误差很大：例如临夏回族自治州的估计穆斯林数只按甘肃全省 7% 计算，实际比例远高于此。
7. **国家宗教事务局“宗教活动场所基本信息”查询系统**（sara.gov.cn）是最权威的逐场所名录，但旧地址 `/zjhdcsjbxx/index.jhtml` 和新地址 `/gjzjswj/zjjcxxcxxt/zjhdcsjbxx/index.shtml` 当前都返回 404，未能获取。这是本图层最大的缺口：如果以后能取得，应替换 OSM 作为场所计数的主来源。
8. 没有找到公开的县级宗教人口数据。用七普分民族人口推算“传统信仰伊斯兰教民族”和“藏族”的县级比例，能显著改善新疆、宁夏、青海、川西的信众估计，属于后续改进（需要民族领域的县级民族构成数据）。
9. 名录未定位：宾川县鸡足山铜瓦殿。道教重点宫观里华山的三处宫观合为一个点；泰山碧霞祠、青城山祖师殿为近似坐标。
11. 仓库里残留 3 个临时检查脚本（`pipeline/_religion_peek_tmp.mjs`、`_religion_peek2_tmp.mjs`、`_religion_check_tmp.mjs`，删除命令被拒），与构建无关，提交前应手动删除；`raw/religion/osm/` 中 `tile_15_108`、`tile_18_*` 也可删除。
10. 不含军事设施（宗教领域不涉及）。
