// 人工整理的大科学装置名单。
// 名单来源：中文维基百科「中华人民共和国国家重大科技基础设施列表」页面的导航框与表格
//   https://zh.wikipedia.org/wiki/中华人民共和国国家重大科技基础设施列表
// 以及 Wikidata 中 P31 为望远镜/天文台/粒子加速器/中微子探测器、P17=中国 的条目（见 raw/science/wikidata/facilities-class-*.json），
// 只取其中属于国家级大科学装置的条目（Wikidata 条目 URL 写在每条的 src 里）。
// 坐标一律从 Wikidata（labels 匹配，P625）取；Wikidata 没有坐标的，用 host（依托单位）的坐标兜底并标注 method。
const WP = 'https://zh.wikipedia.org/wiki/%E4%B8%AD%E5%8D%8E%E4%BA%BA%E6%B0%91%E5%85%B1%E5%92%8C%E5%9B%BD%E5%9B%BD%E5%AE%B6%E9%87%8D%E5%A4%A7%E7%A7%91%E6%8A%80%E5%9F%BA%E7%A1%80%E8%AE%BE%E6%96%BD%E5%88%97%E8%A1%A8';
export const FACILITIES = [
  // labels: 用于 Wikidata 标签匹配的中文名（依次尝试）；host: 依托单位（兜底定位）；hostCity: 维基表格所列城市
  { name: '500米口径球面射电望远镜（FAST）', labels: ['500米口径球面射电望远镜', '中国天眼'], kind: 'telescope', host: '中国科学院国家天文台', src: WP },
  { name: '北京正负电子对撞机', labels: ['北京正负电子对撞机'], kind: 'accelerator', host: '中国科学院高能物理研究所', src: WP },
  { name: '北京同步辐射装置', labels: ['北京同步辐射装置'], kind: 'light_source', host: '中国科学院高能物理研究所', src: WP },
  { name: '高能同步辐射光源', labels: ['高能同步辐射光源'], kind: 'light_source', host: '中国科学院高能物理研究所', src: WP },
  { name: '中国散裂中子源', labels: ['中国散裂中子源'], kind: 'accelerator', host: '中国科学院高能物理研究所', hostCity: '东莞市', src: WP },
  { name: '南方先进光源', labels: ['南方先进光源'], kind: 'light_source', host: '中国科学院高能物理研究所', hostCity: '东莞市', src: WP },
  { name: '上海光源', labels: ['上海光源', '上海同步辐射光源'], kind: 'light_source', host: '中国科学院上海高等研究院', src: WP },
  { name: '国家同步辐射实验室（合肥光源）', labels: ['国家同步辐射实验室', '合肥同步辐射装置'], kind: 'light_source', host: '中国科学技术大学', src: WP },
  { name: '全超导托卡马克核聚变实验装置（EAST）', labels: ['全超导托卡马克核聚变实验装置', '东方超环'], kind: 'fusion', host: '合肥物质科学研究院', src: WP },
  { name: '稳态强磁场实验装置', labels: ['稳态强磁场实验装置'], kind: 'magnet', host: '合肥物质科学研究院', src: WP },
  { name: '兰州重离子研究装置', labels: ['兰州重离子研究装置', '兰州重离子加速器'], kind: 'accelerator', host: '近代物理研究所', src: WP },
  { name: '神光II高功率激光物理实验装置', labels: ['神光II高功率激光物理实验装置', '神光II'], kind: 'laser', host: '上海光学精密机械研究所', src: WP },
  { name: '国家蛋白质科学研究（上海）设施', labels: ['国家蛋白质科学研究（上海）设施'], kind: 'bio', host: '上海高等研究院', src: WP },
  { name: '郭守敬望远镜（LAMOST）', labels: ['郭守敬望远镜', '大天区面积多目标光纤光谱天文望远镜'], kind: 'telescope', host: '中国科学院国家天文台', src: WP },
  { name: '大亚湾反应堆中微子实验', labels: ['大亚湾核反应堆中微子实验', '大亚湾反应堆中微子实验'], kind: 'neutrino', host: '中国科学院高能物理研究所', hostCity: '深圳市', src: WP },
  { name: '江门中微子实验', labels: ['江门地下中微子实验观测站', '江门中微子实验'], kind: 'neutrino', host: '中国科学院高能物理研究所', hostCity: '江门市', src: 'https://www.wikidata.org/wiki/Special:Search?search=Jiangmen+Underground+Neutrino+Observatory' },
  { name: '高海拔宇宙线观测站（LHAASO）', labels: ['高海拔宇宙线观测站'], kind: 'cosmic_ray', host: '中国科学院高能物理研究所', hostCity: '甘孜藏族自治州', src: WP },
  { name: '武汉国家生物安全实验室', labels: ['中国科学院武汉国家生物安全实验室', '武汉国家生物安全实验室'], kind: 'bio', host: '武汉病毒研究所', src: WP },
  { name: '精密重力测量研究设施', labels: ['精密重力测量研究设施'], kind: 'geo', host: '华中科技大学', src: WP },
  { name: '地球系统数值模拟装置', labels: ['地球系统数值模拟装置'], kind: 'computing', host: '大气物理研究所', src: WP },
  { name: '综合极端条件实验装置', labels: ['综合极端条件实验装置'], kind: 'physics', host: '物理研究所', src: WP },
  { name: '大连相干光源', labels: ['大连相干光源'], kind: 'light_source', host: '大连化学物理研究所', src: WP },
  { name: 'X射线自由电子激光实验装置', labels: ['X射线自由电子激光实验装置', '上海硬X射线自由电子激光装置'], kind: 'light_source', host: '上海高等研究院', src: WP },
  { name: '长短波授时系统', labels: ['长短波授时系统'], kind: 'timing', host: '国家授时中心', src: WP },
  { name: '东半球空间环境地基综合监测子午链（子午工程）', labels: ['子午工程'], kind: 'space_weather', host: '国家空间科学中心', src: WP },
  { name: '中国西南野生生物种质资源库', labels: ['中国西南野生生物种质资源库'], kind: 'bio', host: '昆明植物研究所', src: WP },
  { name: '中国遥感卫星地面站', labels: ['中国遥感卫星地面站'], kind: 'remote_sensing', host: '空天信息创新研究院', src: WP },
  // 维基表「强磁场装置｜中国科学院合肥物质科学研究院、华中科技大学｜安徽合肥、湖北武汉」一行拆为稳态（合肥）+ 脉冲（武汉）两项
  { name: '脉冲强磁场实验装置', labels: ['脉冲强磁场实验装置', '国家脉冲强磁场科学中心'], kind: 'magnet', host: '华中科技大学', src: WP },
  { name: '天马望远镜', labels: ['天馬望遠鏡', '天马望远镜', '上海天马射电望远镜'], kind: 'telescope', host: '中国科学院上海天文台', src: 'https://www.wikidata.org/wiki/Special:Search?search=Tianma+Radio+Telescope' },
  { name: '奇台射电望远镜（QTT）', labels: ['奇台射电望远镜'], kind: 'telescope', host: '新疆天文台', src: 'https://www.wikidata.org/wiki/Special:Search?search=Qitai+Radio+Telescope' },
  { name: '稻城圆环阵太阳射电成像望远镜', labels: ['稻城圆环阵太阳射电成像望远镜'], kind: 'telescope', host: '国家空间科学中心', src: 'https://www.wikidata.org/wiki/Special:Search?search=Daocheng+Solar+Radio+Telescope' },
  { name: '阿里原初引力波观测站', labels: ['阿里计划', '阿里原初引力波观测站'], kind: 'telescope', host: '高能物理研究所', src: 'https://www.wikidata.org/wiki/Special:Search?search=Ali+CMB+Polarization+Telescope' },
  { name: '云南天文台40米射电望远镜', labels: ['云南天文台40米射电望远镜'], kind: 'telescope', host: '中国科学院云南天文台', src: 'https://www.wikidata.org/wiki/Special:Search?search=Yunnan+40m+Radio+Telescope' },
  { name: '中国锦屏地下实验室', labels: ['中国锦屏地下实验室', '锦屏地下实验室'], kind: 'underground_lab', host: '清华大学', hostCity: '凉山彝族自治州', src: 'https://www.wikidata.org/wiki/Special:Search?search=China+Jinping+Underground+Laboratory' },
];
