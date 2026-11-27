# 城市与产业特色（cities）

图层文件：`data/layers/cities.json`（约 1.3 MB）
脚本：

| 脚本 | 作用 |
|---|---|
| `pipeline/cities-fetch.mjs [stage…]` | 下载并缓存全部原始数据到 `raw/cities/`。stage：`wikidata geonames wikilists citywiki miit tier fortune fortunehq fortunewiki listed capitals convert` |
| `pipeline/cities.mjs` | 只读缓存，生成城市点、地级/县级列、hex 列、名单；最后自动调用城区推导 |
| `pipeline/cities-districts.mjs` | 读取 `data/layers/` 下**当时已存在**的其他图层，推导《文明》城区与「城市特色」，写回 cities.json。可单独重跑（其他图层更新后直接 `node pipeline/cities-districts.mjs`） |
| `pipeline/cities-curated.mjs` | 人工整理的「别称 / 产业名片」**候选**清单（必须经维基百科核实才进图层） |
| `pipeline/cities-fortune-overrides.json` | 世界 500 强公司名 → 维基百科条目名（只给条目名，城市仍由条目信息框解析） |
| `pipeline/cities-util.mjs`, `cities-pdf.mjs` | 抓取缓存、Wikidata SPARQL、信息框解析、PDF 文本抽取 |

工具依赖：`pdfjs-dist@4.10.38` 装在 `raw/cities/tools`（`npm i --prefix raw/cities/tools pdfjs-dist`），用于读工信部 PDF。

## 数据来源

| # | 来源 | 发布方 | URL | 许可 | 年份 |
|---|---|---|---|---|---|
| 1 | 行政区划边界 `center`（行政中心坐标） | 阿里云 DataV.GeoAtlas | https://geo.datav.aliyun.com/areas_v3/bound/ （本项目 raw/boundaries 已缓存） | 公开下载 | 约 2022–2023 |
| 2 | 地级行政区条目（P442 区划码、P625 坐标、P1082 人口、维基链接）；省级 P36 首府 | Wikidata | https://query.wikidata.org/ | CC0 | 2026-11 检索 |
| 3 | cities15000 城市点与人口 | GeoNames | https://download.geonames.org/export/dump/cities15000.zip | CC BY 4.0 | 2026-11 |
| 4 | 《2025新一线城市魅力排行榜》337 城分级完整名单 + 前 112 名魅力指数 | 第一财经·新一线城市研究所（买购网转载全表；原榜单图片） | https://www.maigoo.com/news/733623.html ；榜单解读 https://www.yicai.com/news/102638963.html | 新闻转载 | 2025（2026 年 5 月发布的是「指数报告」，未见完整分级名单） |
| 5 | 2022 年 45 个国家先进制造业集群（带参与城市的全称） | 工信部（澎湃新闻转载名单表格） | https://m.thepaper.cn/baijiahao_20988380 | 政府公开信息 | 2022-11 |
| 6 | 2024 年国家先进制造业集群名单（35 个，附件 PDF） | 工信部 / 中国政府网 | https://www.gov.cn/zhengce/zhengceku/202412/P020241216828680409717.pdf | 政府公开信息 | 2024-12 |
| 7 | 2026 年国家先进制造业集群公示（16 个，缩写城市组合） | 凤凰网「城市24小时」转述工信部公示 | https://news.ifeng.com/c/8xok7SSsZ0O | 新闻 | 2026-11（公示，未正式公布） |
| 8 | 集群名称核对（深广高端医疗器械 / 广深佛莞智能装备） | 深圳市人民政府 | http://www.sz.gov.cn/cn/xxgk/zfxxgj/zwdt/content/post_10288685.html | 政府公开信息 | 2022-12 |
| 9 | 区域集群参与城市核对（浙东工业母机、环杭州湾纺织服装等有宁波参与） | 潮新闻 | https://tidenews.com.cn/news.html?id=2975748 | 新闻 | 2024-12 |
| 10 | 国家级经济技术开发区名录（按省，232 个） | 商务部外资司「开发区导航」 | https://wzs.mofcom.gov.cn/gjjjjjskfqhbjjjhzq/kfqdh/art/2022/art_437a75a109554c5db515361a33a66558.html | 政府公开信息 | 2021-06（+ 维基百科列出的 2021 年后新批） |
| 11 | 国家级高新技术产业开发区（表格含省份） | 维基百科 | https://zh.wikipedia.org/wiki/国家级高新技术产业开发区 | CC BY-SA 4.0 | 2026-11 检索 |
| 12 | 国家级经济技术开发区（补 2021 年后批次）、自贸试验区片区、国家中心城市、副省级市、计划单列市、国家级新区 | 维基百科 | https://zh.wikipedia.org/wiki/国家级经济技术开发区 等 | CC BY-SA 4.0 | 2026-11 检索 |
| 13 | 2026 年《财富》世界 500 强（122 家中国公司，含港台） | 财富中文网 | https://www.fortunechina.com/fortune500/c/2026-07/28/content_475298.htm | 引用排名与公司名 | 2026-07 |
| 14 | 500 强公司总部：zh.wikipedia 公司条目信息框 location；Wikidata P159 | Wikipedia / Wikidata | — | CC BY-SA / CC0 | 2026-11 |
| 15 | 深交所 A 股列表（含省份、城市、行业） | 深圳证券交易所 | https://www.szse.cn/api/report/ShowReport?SHOWTYPE=xlsx&CATALOGID=1110&TABKEY=tab1 | 交易所公开信息 | 2026-11 |
| 16 | 上交所主板 + 科创板股票列表（含省份、证监会行业） | 上海证券交易所 | https://query.sse.com.cn/sseQuery/commonQuery.do?sqlId=COMMON_SSE_CP_GPJCTPZ_GPLB_GP_L | 交易所公开信息 | 2026-11 |
| 17 | 北交所在市股票（行情列表）+ 全部 A 股注册地址（F10 公司概况） | 东方财富 | https://push2.eastmoney.com/api/qt/clist/get ；https://datacenter.eastmoney.com/securities/api/data/v1/get?reportName=RPT_F10_BASIC_ORGINFO | 公开网页数据，仅用于定位注册地 | 2026-11 |
| 18 | 城市条目 wikitext：信息框 `nickname` 字段；正文用于核实人工名片 | 维基百科 | https://zh.wikipedia.org/ （每条别称的 `src` 指向具体条目） | CC BY-SA 4.0 | 2026-11 |
| 19 | List of city nicknames in China | 英文维基百科 | https://en.wikipedia.org/wiki/List_of_city_nicknames_in_China | CC BY-SA 4.0 | 2026-11 |
| 20 | 简繁转换 | zh.wikipedia 解析接口（variant=zh-cn/zh-hant/zh-hk/zh-tw） | https://zh.wikipedia.org/w/api.php | — | — |

城区推导额外读取的本项目图层（不是新来源，引用各自 sources/*.md）：science、transport、economy、population、census、energy、mining、culture、religion；livelihood、agriculture、hazards 也会被加载（`civ.layersUsed` 会列出），但当前规则不用其中任何列。

## 图层内容

**points（370 个，kind = `city`）**：每个地级单位一个点，坐标 = DataV `center`（政府驻地；缺失时用 Wikidata P625，再退到质心）。`props`：
`adcode, kind, prov, provName, centerFrom, wikidata, zhwiki, isCapital, isMunicipality, tier/tierName/tierRank/charmIndex, gnName/gnPop/gnId, wdPop/wdPopYear, designations[], nicknames[{nick,cat,county,src}], features[{text,cat,county,src}]（核实的产业特色词，如 大庆油田、镇江香醋）, slogans[{text,en,src}]（英文维基城市口号，不算别称）, clusters[{name,batch,status,field}], etdz[], hitech[], ftz[], fortune500[{rank,name}], listedA/listedManuf/listedFin/listedIT/listedStar, districts[{type,name,score,evidence}], signature{text,from,src}`

**city 列**：`tier2025, charmIndex2025, tierRank2025, gnPop, wdPop, clusters, clusters2026, etdz, hitech, ftzAreas, fortune500, listedA, listedManuf, listedFin, listedIT, listedStar, capital, designations, nicknames, features, districts, districtCount, signature, d_<城区>`（11 个城区各一列证据分）。

**county 列**：`listedA`（按注册地址解析到区县）。**只覆盖约 67%**：5,568 家已定位到地级单位的公司中 3,710 家解析到区县，其余 1,858 家注册地址只写到「高新区/经开区/某某路」，没有区县名，只计入城市列（西安 66 vs 县级合计 8、合肥 92 vs 17、天津 75 vs 25、武汉 82 vs 32）。

**hex 列**：`cityTier`（城市中心格，6=一线…1=五线）、`listedA`（上市公司落到注册区县的县治格；解析不到区县的约三分之一放在城市行政中心格）、`devZones`、`clusters`、`districtCount`（均在城市中心格）。两个地级单位行政中心落在同一格的有 2 处：太原市+晋中市（hex 9157）、珠海市+澳门（hex 19868）；`cityTier`、`districtCount` 取较大值（显示太原、珠海），`devZones`、`clusters`、`listedA` 相加。三沙市行政中心在南海，`hex=-1`（离网，见 SCHEMA），不进 hex 列。

**lists**：`clusters`（96 条：2022 年 45 + 2024 年 35 + 2026 公示 16，含参与城市 adcode、领域、来源、备注）、`zones`（430 条：经开区 232、高新区 174、自贸片区 24）、`fortune500`（122 条，含总部城市与解析方式 `how`）。

## 处理方法

1. **中心坐标**：省级 DataV 文件的子要素 `center`（行政中心）。hex 用 `hexOfLonLat`，落在海上时用 `landHexOfLonLat`。
2. **中心城市人口（GeoNames）**：行政中心 30 km 内，依次取 10 km 内的 PPLC、10 km 内的 PPLA、最近的 PPLA2、（省会/直辖市）最近的 PPLC/PPLA、15 km 内最近的任意城市点。GeoNames 人口口径不统一（上海 2487 万是全市，深圳 1749 万是全市，拉萨 87 万是全市），**只作参考**。质量闸：GeoNames 点的中文名须含本市或所辖某区县的简称，且人口不超过 Wikidata 全市人口的 105%，否则置空（14 个：吴忠 720 万、武汉、十堰、巴彦淖尔、云浮、中卫、石河子、大兴安岭超过全市人口；扬州错配镇江、珠海错配澳门、五家渠错配昌吉等名称不符）；官方城区常住人口请用 population 图层 `urbanCore2020`（七普《中国人口普查分县资料》），城区推导的「社区」用的就是它。
3. **城市分级**：解析转载页的「2025年一二三四五线城市划分名单」（一线 4、新一线 15、二线 30、三线 70、四线 90、五线 128，共 337，与原文个数逐档核对一致），排名与魅力指数只有前 112 名。
4. **先进制造业集群**：2022 年名单的正式名称本身带参与城市（如「武汉市、襄阳市、十堰市、随州市汽车集群」），按名称前缀解析；2024 年与 2026 年名称是缩写（「成德绵自凉」=成都/德阳/绵阳/自贡/凉山），在 `cities.mjs` 的 `CLUSTER_CITIES` 中逐字对应到地级市并在 `CLUSTER_NOTE` 写明解读；区域名（京津冀、浙东、苏南、滇中、桂西南、湘中南）只落到名称或报道明确的城市，其余不落。
5. **开发区**：经开区以商务部名录为准（按省分组，名称→城市用「地级全名 > 地级简称 > 县级全名 > 县级简称」匹配并限定省份），维基百科补 2021 年以后新批；高新区用维基百科表格（含省份）；名称里不含地名的少数园区（中关村、东侨、宾西、明水、陕西航空/航天、洋浦等）在 `ZONE_OVERRIDE` 人工对应到所在城市。
6. **国家级身份**：国家中心城市 / 副省级市 / 计划单列市 / 国家级新区——候选城市名必须在对应维基百科条目正文中出现才收录。
7. **世界 500 强总部**（122 家中国公司，115 家解析成功），按优先级：① zh.wikipedia 公司条目信息框 `location`（条目名按公司全称、去「有限公司」、加「集团」几种写法批量请求，或 `cities-fortune-overrides.json` 指定；信息框参数分隔符在行首或行尾都能解析）；①b 以上都没有条目时，用 zh.wikipedia 全文搜索（`cities-fetch.mjs fortunesearch`）的第一条结果，要求它是公司条目（有公司信息框）、条目名含公司字号前两字之一且共有 ≥ 2 字（或正文含公司简称），如 恆力集團、盛虹控股集團、友邦保險、廣西投資集團；② Wikidata P159 总部所在地上溯到带 P442 区划码的行政区（候选条目须中文标签与公司名互相包含）；③ 公司名以地级市名开头（厦门象屿、铜陵有色…，`how=name-prefix`）；④ 与 A 股简称一致取注册地（紫金矿业、顺丰控股…，`how=a-share:代码`）。①② 不一致时采用 ① 并记入缺口。公司名以省名开头（山东能源、湖南钢铁、广西投资…）时，任何来源给出的总部都必须在该省，否则丢弃。每条的 `how/src` 都在 `lists.fortune500` 里。
8. **A 股上市公司**（5,590 家：深 2,905、沪 2,319、北 366）：深交所用官方「城市」列；沪、北用东方财富 F10 注册地址，按交易所给出的省份限定后匹配城市/区县名；按证监会门类统计制造业 C、金融 J、信息技术 I。按**注册地**而不是办公地统计。
9. **别称 / 名片**：(a) 维基百科城市条目信息框 `nickname`（234 条，124 市）：括号内的另一别称拆开（「芙蓉城（蓉城）」→ 芙蓉城、蓉城），与本市现辖区县同名的去掉（福州「长乐」「晋安」、衢州「柯城」等 15 条，易与地名混淆），整词「煤城/煤都、油城、钢城/钢都、瓷都/陶都、盐都、车城/汽车城」归入对应产业类；(b) `cities-curated.mjs` 中 191 条人工候选，每条必须在城市（或县级市/县）条目 wikitext 中找到该别称（或指定的 `strict` 字符串，简繁体都试）才收录，145 条通过，43 条未核实丢弃，3 条古称与现辖区同名去掉（杭州「临安」、苏州「姑苏」、西安「长安」）。带 `strict` 的是产业特色词而不是别称（大庆油田、鄂尔多斯 煤炭、淄博 陶瓷、深圳 科技创新…），单独放进 `features`；(c) 英文维基城市口号表单独放进 `slogans`，不算别称、不参与城区推导。衢州「西安」、滁州「清流/新昌/滁县」这类是维基百科信息框列出的古称，与本市现辖区县不同名，保留在 `nicknames`（cat=name）。每条名片的 `src` 是核实它的条目 URL。
10. **城区推导**（`cities-districts.mjs`）：每类城区把多条证据加分，合计 ≥ 0.5 才列入，并附中文证据串；`civ.districtRules` 里有每类规则全文。七普行业区位商 = 该市某行业就业占比 ÷ 有数据城市的人口加权均值（census 图层只有约 110–124 个地级单位有细分行业）。

## 《文明》映射建议

| 城区 | 主要证据 | 当前命中城市数 |
|---|---|---|
| 政府广场 Government Plaza | 省会、直辖市、特别行政区 | 33 |
| 学院 Campus | 高校数/双一流、中科院院所、R&D 强度、科创板公司、软件/研发就业区位商、科技名片 | 39 |
| 工业区 Industrial Zone | 先进制造业集群、国家级园区、第二产业占比、制造业 A 股、工业/能源名片、制造/采掘区位商、煤电、煤矿、重要矿产地 | ≈190 |
| 商业中心 Commercial Hub | 城市分级前三档、世界 500 强总部、A 股数量、金融股、自贸片区、商贸名片、金融就业区位商 | ≈60 |
| 港口 Harbor | 港口货物吞吐量 ≥ 1000 万吨、港口点、水运就业 | 61 |
| 剧院广场 Theater Square | 世界遗产、历史文化名城、文化得分前 20%、一级博物馆、国保单位、剧院、文化名片 | ≈150 |
| 圣地 Holy Site | 佛教/道教名山、全国重点寺观、知名宗教场所、宗教名片 | ≈50 |
| 航空港 Aerodrome | 机场旅客吞吐量 ≥ 1000 万人次、航空/低空类集群 | ≈46 |
| 水坝 Dam | 百万千瓦级常规水电站（抽水蓄能不计，只在证据里注明）、水电装机 ≥ 3 GW | 38 |
| 娱乐区 Entertainment Complex | 5A 景区 ≥ 2、国家公园、旅游得分前 25%、旅游名片 | ≈113 |
| 社区 Neighborhood | 七普城区常住人口 ≥ 300 万（或常住人口 ≥ 800 万） | 48 |
| 军营 Encampment | **不使用**（不收录军事设施） | 0 |

- 城市视图：用 `districts` 的 `score` 排序取前 N 个当作这座城的城区；`evidence` 直接做悬浮提示。
- 「城市特色」：`signature` 优先取核实过的产业类别称（十堰「车城」、景德镇「瓷都」、鞍山「钢都」、大庆「油城」、自贡「盐都」、绵阳「中国科技城」、金华·永康「五金之都」），否则取最突出的制造/采掘/科研/金融就业区位商（长春「汽车制造重镇」、邯郸「钢铁冶炼重镇」、南京「软件和信息技术服务重镇」），再否则取核实的产业特色词（`features`，如 深圳「科技创新」、鄂尔多斯「煤炭」），再否则取先进制造业集群名或信息框别称。
- 金币加成：`fortune500`、`listedA`；生产力加成：`clusters`、`etdz+hitech`、`listedManuf`；科技加成：`listedStar`、`hitech`。
- 城市等级 / 人口规模图标：`tier2025`（一线=6 星…五线=1 星）。

## 已知缺口

- **城市分级**：2026 年第一财经只发布了「指数报告」，没找到 337 城完整分级，所以用 2025 版；分级表来自买购网转载（原榜单是图片），排名与魅力指数只有前 112 名。港澳台、海南省直辖县、新疆兵团城市、神农架等不在 337 城内，`tier` 为 null。
- **先进制造业集群**：2022 年名单用的是澎湃新闻转载的工信部表格（工信部官网原页未能直接取得）。「广州市高端医疗器械集群」「东莞市智能装备集群」两个名字在转载中似有截断，深圳市政府网作「深广高端医疗器械集群」「广深佛莞智能装备集群」，参与城市按后者落。区域型集群未落到城市：苏南特钢材料、桂西南关键金属材料、湘中南稀有金属新材料；京津冀类集群未落河北具体城市；浙东工业母机、环杭州湾纺织服装、浙东北低空装备只落宁波；长三角大飞机只落上海；滇中稀贵金属只落昆明。2026 年 16 个只是公示，`status=公示`，不计入 `clusters` 列（单列 `clusters2026`）。
- **开发区**：经开区以商务部 2021-06 名录（232 个）为准，之后的退出/合并没有剔除（维基百科称 2026 年为 223 个）；2021 年后新批的只能从维基百科补，可能不全。高新区 174 个 = 维基百科表格（表头写明「截至 2022 年 6 月」173 家）+ 雄安（2026），**2022 年下半年至 2025 年新批的国家高新区可能缺失**。自贸试验区片区只解析到片区名里有地名的；海南自贸港（全岛）未落。
- **世界 500 强**：7 家总部未解析：山东能源（条目无信息框）、湖南钢铁、蜀道投资（搜索首条不是公司条目）、德龙钢铁（搜索首条是「中国宝武钢铁集团」，按规则拒收）、苏商建设、文晔、和硕（「和硕」是消歧义页）。来源冲突（采用维基百科）：恒力集团 维基百科「恆力集團」信息框=苏州吴江盛泽镇，Wikidata P159=宿州市（Wikidata 错误），现落苏州；江西铜业 维基百科「江西铜业股份」=南昌，Wikidata=鹰潭；晋能控股 维基百科=大同，Wikidata=太原。冲突清单在 `raw/cities/build_gaps.json`。港台公司按条目落到 810000/710000。
- **A 股**：按注册地，不是实际经营地（如华能国际注册在雄安，落保定）；22 家注册地无法解析（多为境外注册的红筹 / CDR，如中国移动、中国海油、百济神州、华润微），不计入任何城市。北交所没有行业字段，不计入 `listedManuf/Fin/IT`。
- **别称**：43 条人工候选在维基百科条目里找不到原文，已丢弃（如长春「汽车城」、温州「鞋都」、洛阳「九朝古都」、上海「魔都」、宜春「亚洲锂都」，完整清单见 `raw/cities/build_gaps.json`）。这不代表别称不存在，只是维基百科条目里没有原文；百度百科有反爬，未用。信息框 `nickname` 只有 124 个城市有。`features` 的特色词（煤炭、陶瓷、科技创新、工业城市）只核实「在条目正文出现」，不保证是正式称号，所以不放进 `nicknames`。
- **中心城市人口**：GeoNames 口径混杂（有的是全市、有的是城区），城区人口请用 population 图层的七普城区人口；未通过质量闸的 14 个已置空，通过的也只是参考值。
- **A 股区县覆盖**：县级 `listedA` 只含解析到区县的 67%，不能按县加总得到城市值；hex `listedA` 把其余 1,858 家放在城市行政中心格。
- **城区推导**依赖其他图层：census 细分行业只有约 110–124 个地级单位有，其余城市没有区位商证据；economy 的第二产业占比只有 106 个城市；79 个地级单位（多为海南省直辖县、新疆兵团城市、西藏/甘肃/四川小城市）没有任何城区达到阈值。
- **其他**：Wikidata 缺海东市（630200）的 P442，海东用 DataV 坐标，无 Wikidata 链接。南海三沙在点表里，但 `hex=-1`（离网，按 SCHEMA offGrid），不进任何 hex 列。
- **抓取故障**：zh.wikipedia 与 Wikidata `wbsearchentities` 多次 429（与其他领域共享限流），所以改成每 20 条一次的批量 wikitext 请求和单条 SPARQL 标签匹配；工信部官网、黑龙江/陕西工信厅转载页 404 或正文是图片，改用澎湃新闻、深圳政府网转载；财富中文网公司详情页（总部字段）为空，改用维基百科 / Wikidata。抓取失败记录在 `raw/cities/fetch_failed.json`。
- 抓取过程中误下了 GeoNames `alternateNamesV2.zip`（205 MB，未使用），在 `raw/cities/geonames/`，可以删除。
- `pipeline/_cities_*_tmp.mjs` 是探测用的临时脚本，没有被管线调用，可以删除（本次清理时删除命令被权限拒绝，需用户手动删）。
