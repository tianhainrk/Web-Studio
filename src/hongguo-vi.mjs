// /home/user/games/honggou/web/vi-translations.mjs
// Vietnamese translations for Hongguo filter dimensions, options, and ranking boards

export const DIM_LABELS_VI = {
  genre: { label: 'Thể loại', all: 'Tất cả thể loại' },
  category_dim_theme: { label: 'Chủ đề', all: 'Tất cả chủ đề' },
  category_dim_role: { label: 'Thiết lập', all: 'Tất cả thiết lập' },
  category_dim_epoch: { label: 'Bối cảnh', all: 'Tất cả bối cảnh' },
  sort: { label: 'Khuyến nghị', all: 'Mặc định' },
  gender: { label: 'Khán giả', all: 'Tất cả khán giả' },
  online_time: { label: 'Thời gian', all: 'Mọi lúc' },
};

export const OPTION_LABELS_VI = {
  // Thể loại (genre)
  '真人剧': 'Phim người đóng',
  '漫剧': 'Mạn kịch (Truyện động)',
  'AI剧': 'Phim AI',

  // Chủ đề (category_dim_theme)
  '动作': 'Hành động',
  '冒险': 'Phiêu lưu',
  '魔幻': 'Ma huyễn',
  '爱情': 'Tình yêu',
  '家庭': 'Gia đình',
  '家族': 'Gia tộc',
  '萌宝': 'Manh bảo (Bé cưng)',
  '悬疑': 'Trinh thám / Bí ẩn',
  '志怪': 'Chí quái / Linh dị',
  '古装': 'Cổ trang',
  '玄幻': 'Huyền huyễn',
  '奇幻': 'Kỳ ảo',
  '成长': 'Trưởng thành',
  '传奇': 'Truyền kỳ',
  '年代': 'Niên đại',
  '都市': 'Đô thị',
  '青春': 'Thanh xuân',
  '喜剧': 'Hài hước',
  '科幻': 'Khoa học viễn tưởng',
  '灾难': 'Thảm họa',
  '战争': 'Chiến tranh',
  '综艺': 'Giải trí / Show',
  '剧情': 'Chính kịch',
  '逆袭': 'Nghịch tập (Vượt lên)',
  '惊悚': 'Giật gân',
  '恐怖': 'Kinh dị',

  // Thiết lập / Nhân vật (category_dim_role)
  '女强': 'Nữ cường',
  '女尊': 'Nữ tôn',
  '神女': 'Thần nữ',
  '大男主': 'Đại nam chủ',
  '男强': 'Nam cường',
  '忠诚男主': 'Nam chính chung tình',
  '天之骄子': 'Thiên chi kiêu tử',
  '热血硬汉': 'Nhiệt huyết cứng cỏi',
  '群像': 'Quần tượng (Nhiều tuyến)',
  '团宠': 'Đoàn sủng (Cả nhà cưng)',
  '大叔': 'Chú lớn tuổi',
  '美强惨': 'Đẹp - Mạnh - Bi thương',
  '小人物': 'Nhân vật nhỏ bé',
  '反派主角': 'Chính diện phản diện',
  '霸道男主': 'Nam chính bá đạo',
  '市井英雄': 'Anh hùng bình dân',
  '商界女王': 'Nữ hoàng thương trường',
  '直爽女主': 'Nữ chính thẳng thắn',
  '大女主': 'Đại nữ chủ',
  '战神': 'Chiến thần',
  '神豪': 'Thần hào (Siêu giàu)',
  '龙王': 'Long Vương',
  '总裁': 'Tổng tài',
  '业界精英': 'Tinh anh trong ngành',
  '医生': 'Bác sĩ',
  '法医': 'Pháp y',
  '律师': 'Luật sư',
  '特工': 'Đặc công',
  '黑客': 'Hacker',
  '厨师': 'Đầu bếp',
  '厨娘': 'Nữ đầu bếp',
  '拳击手': 'Võ sĩ quyền anh',
  '主播': 'Streamer',
  '豪门千金': 'Thiên kim hào môn',
  '落魄千金': 'Thiên kim sa cơ',
  '真假千金': 'Thiên kim thật giả',
  '侠客': 'Hiệp khách',
  '剑客': 'Kiếm khách',
  '刺客杀手': 'Sát thủ / Thích khách',
  '武林高手': 'Cao thủ võ lâm',
  '少帅': 'Thiếu soái',
  '军阀': 'Quân phiệt',
  '书生': 'Thư sinh',
  '女帝': 'Nữ đế',
  '将军': 'Tướng quân',
  '世子': 'Thế tử',
  '学神': 'Học thần',
  '天才': 'Thiên tài',
  '神童': 'Thần đồng',
  '天生灵骨': 'Thiên sinh linh cốt',
  '锦鲤': 'Cá chép may mắn',
  '狼人': 'Người sói',
  '萌宠': 'Thú cưng đáng yêu',
  '傲娇': 'Ngạo kiều (Ngoài lạnh trong nóng)',
  '高冷禁欲': 'Cao lãnh cấm dục',
  '嘴硬心软': 'Miệng cứng lòng mềm',
  '甜妹': 'Cô gái ngọt ngào',
  '御姐': 'Ngự tỷ (Chị đại)',
  '古灵精怪': 'Lém lỉnh tinh quái',
  '乖乖女': 'Cô gái ngoan hiền',
  '大小姐': 'Đại tiểu thư',
  '灰姑娘': 'Lọ Lem',
  '腹黑': 'Phúc hắc (Thâm trầm)',
  '毒舌': 'Độc miệng',
  '病娇': 'Bệnh kiều',
  '高冷': 'Lạnh lùng',
  '戏精': 'Thánh diễn sâu',
  '作精': 'Đỏng đảnh',
  '痞少': 'Thiếu gia bất cần',
  '宠夫': 'Sủng chồng',
  '宠妻': 'Sủng vợ',
  '年龄差': 'Chênh lệch tuổi tác',
  '年上': 'Tình yêu niên thượng',
  '年下': 'Tình yêu niên hạ',
  '白月光': 'Bạch nguyệt quang',
  '欢喜冤家': 'Oan gia ngõ hẹp',
  '姐弟恋': 'Tình chị em',
  '强强联合': 'Cường cường liên thủ',
  '极品亲戚': 'Họ hàng cực phẩm',
  '后妈': 'Mẹ kế',

  // Bối cảnh (category_dim_epoch)
  '未来': 'Tương lai',
  '架空': 'Giá không (Hư cấu)',
  '现代': 'Hiện đại',
  '古代': 'Cổ đại',
  '民国': 'Dân quốc',
  '乡村': 'Nông thôn',
  '校园': 'Học đường',
  '职场': 'Công sở',
  '商界': 'Thương trường',
  '黑道': 'Hắc đạo',
  '豪门': 'Hào môn',
  '世家': 'Thế gia',
  '娱乐圈': 'Giới giải trí',
  '星际': 'Tinh tế (Vũ trụ)',
  '游戏世界': 'Thế giới game',
  '荒岛': 'Hoang đảo',
  '异界': 'Dị giới',
  '方言': 'Phương ngôn',

  // Khuyến nghị / Sắp xếp (sort)
  '最新上架': 'Mới lên sóng',
  '最高热度': 'Độ hot cao nhất',
  '最高收藏': 'Yêu thích nhất',

  // Khán giả (gender)
  '男频': 'Dành cho Nam',
  '女频': 'Dành cho Nữ',

  // Thời gian (online_time)
  '7天内上新': 'Mới trong 7 ngày',
  '14天内上新': 'Mới trong 14 ngày',
  '30天内上新': 'Mới trong 30 ngày',
  '90天内上新': 'Mới trong 90 ngày',
};

export const RANK_CONTENT_VI = {
  all: 'Tất cả',
  human: 'Phim người đóng',
  comic_series_rank: 'Mạn kịch',
  ai_playlet: 'Phim AI',
  series_album: 'Phim nhiều mùa',
};

export const RANK_BOARD_VI = {
  '推荐榜': 'BXH Đề xuất',
  '热播榜': 'BXH Đang hot',
  '臻果榜': 'BXH Tuyển chọn',
  '预约榜': 'BXH Đặt trước',
  '新剧榜': 'BXH Phim mới',
  '热搜榜': 'BXH Tìm kiếm hot',
  '追更榜': 'BXH Đang theo dõi',
  '必看榜': 'BXH Đáng xem',
  '收藏榜': 'BXH Yêu thích',
  '新季榜': 'BXH Mùa mới',
};

export function translateOption(name) {
  return OPTION_LABELS_VI[name] || name;
}

export function translateScore(score) {
  return String(score || '')
    .replace(/万推荐/g, ' vạn đề xuất')
    .replace(/万热度/g, ' vạn độ hot')
    .replace(/万在看/g, ' vạn đang xem')
    .replace(/万收藏/g, ' vạn yêu thích')
    .replace(/万预约/g, ' vạn đặt trước')
    .replace(/推荐/g, ' đề xuất')
    .replace(/热度/g, ' độ hot');
}
