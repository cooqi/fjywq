'use strict';
/**
 * 选座云函数（需登录后选座）
 * action:
 *   - getSeatMap  : 读取座位图（分区含已选统计 + 已占座位含备注 + 我的座位，管理员额外返回 isAdmin 与占座人昵称）
 *   - getRoster   : 名单预览（Excel 排版用，返回全部占座人的昵称+备注，昵称与备注均为选座时公开的信息）
 *   - submit      : 提交选座（应用层先查后写 + 失败回滚，每座位独立备注，整批备注字段仅作旧版兼容）
 *   - releaseMine : 释放自己的已选座位（选座保存后可修改）
 *   - releaseAny  : 管理员释放任意人的座位（服务端二次校验管理员身份）
 *   - updateRemark: 修改已选座位的备注（本人可改自己的，管理员可改任意人的，服务端二次校验）
 *   - setSeatTags : 修改已选座位的标签（本人可改自己的，管理员可改任意人的，服务端二次校验）
 * 无座模式（Concert.no_seat_mode，音乐节站区）：座位表照常按分区×格子配置，
 *   用户端不渲染格子与座位号，只点选分区；submit 收到 row/col 非正数时服务端在区内
 *   自动分配最小空闲格，并按区维护递增 assign_no（区内分配号）作为对用户展示的票号；
 *   非管理员接口返回同步遮蔽真实行列坐标，仅管理员可见明细。
 * 说明：uniCloud-支付宝云不支持数据库事务，故采用「提交前重新查询已占集合 → 逐条写入 →
 * 任一条失败则删除本次已写入记录」的方式实现整批原子效果。
 */
const db = uniCloud.database();
const dbCmd = db.command;

const AREA_COLLECTION = 'seat_area';
const SELECT_COLLECTION = 'seat_selection';
// 同一用户 1 分钟内的提交次数上限（简易限流）
const RATE_LIMIT_PER_MINUTE = 10;

// 服务端二次校验管理员权限（不信任前端传入的 role）
async function isAdminUser(userId) {
	if (!userId) return false;
	try {
		const res = await db.collection('user-info').doc(userId).get();
		const user = res.data && res.data[0];
		if (!user) return false;
		return ['s_admin', 'admin'].includes(user.role);
	} catch (err) {
		console.error('管理员校验失败:', err);
		return false;
	}
}

function seatKey(areaId, row, col) {
	return `${areaId}-${row}-${col}`;
}

function rowLabel(area, row) {
	if (Number(area && area.rowLabelType) === 2) {
		let n = row - 1;
		let label = '';
		do {
			label = String.fromCharCode(65 + (n % 26)) + label;
			n = Math.floor(n / 26) - 1;
		} while (n >= 0);
		return label;
	}
	return String(row);
}

// 排号/列号：优先取分区自定义编号数组，为空时回退到默认序号
function rowLabelOf(area, row) {
	const arr = (area && area.rowLabels) || [];
	const text = arr[row - 1] == null ? '' : String(arr[row - 1]).trim();
	if (text) return text;
	
	return rowLabel(area, row);
}

function colLabelOf(area, col) {
	const arr = (area && area.colLabels) || [];
	const text = arr[col - 1] == null ? '' : String(arr[col - 1]).trim();
	if (text) return text;
	
	return String(col);
}

function buildSeatLabel(area, row, col) {
	const r = rowLabelOf(area, row);
	const c = colLabelOf(area, col);
	const rText = /[排座]$/.test(r) ? r : `${r}排`;
	const cText = /[号座]$/.test(c) ? c : `${c}号`;
	const name = (area && area.name) || '';
	// 分区名与排号之间加空格，避免「VIP1 11排」与「VIP 11排」产生歧义
	return name ? `${name} ${rText}${cText}` : `${rText}${cText}`;
}

// 无座模式下对用户展示的票号文本：如「A区 12号」，不暴露真实排/列
function buildAnonLabel(area, assignNo) {
	const name = (area && area.name) || '';
	return `${name} ${assignNo}号`;
}

// 无座模式：按区汇总已占坐标、无效座与历史最大分配号，供自动分配用
function buildAreaAlloc(area, selections) {
	const invalidSet = {};
	(Array.isArray(area.invalidSeats) ? area.invalidSeats : []).forEach(s => {
		if (s && s.row && s.col) invalidSet[`${s.row}-${s.col}`] = true;
	});
	const usedSet = {};
	let maxAssign = 0;
	(selections || []).forEach(item => {
		if (item.areaId !== area._id) return;
		usedSet[`${item.row}-${item.col}`] = true;
		const no = Number(item.assign_no) || 0;
		if (no > maxAssign) maxAssign = no;
	});
	return { invalidSet, usedSet, maxAssign };
}

// 无座模式自动分配：按 row→col 顺序找区内最小空闲可售票位，扫完返回 null 表示本区已满
function allocSeat(area, alloc) {
	const rows = Number(area.rows) || 0;
	const cols = Number(area.cols) || 0;
	for (let r = 1; r <= rows; r++) {
		for (let c = 1; c <= cols; c++) {
			const key = `${r}-${c}`;
			if (alloc.usedSet[key] || alloc.invalidSet[key]) continue;
			return { row: r, col: c };
		}
	}
	return null;
}

// 读取分区配置（含自定义编号数组），按 sort 排序；getSeatMap / getRoster 共用
async function fetchAreas(concertId) {
	const areasRes = await db.collection(AREA_COLLECTION).where({ concertId }).get();
	const areas = (areasRes.data || []).map(item => {
		const isStage = !!item.isStage;
		const rows = Number(item.rows) || 0;
		const cols = Number(item.cols) || 0;
		
		return {
			_id: item._id,
			name: item.name,
			rows: isStage ? 0 : rows,
			cols: isStage ? 0 : cols,
			rowLabelType: Number(item.rowLabelType) || 1,
			price: Number(item.price) || 0,
			color: item.color || '#4A90D9',
			sort: Number(item.sort) || 0,
			gridX: Number(item.gridX) || 0,
			gridY: Number(item.gridY) || 0,
			// 排号递增方向：1=向下 2=向上 3=向右（竖排） 4=向左（竖排），只影响渲染轴向
			rowDir: [1, 2, 3, 4].indexOf(Number(item.rowDir)) >= 0 ? Number(item.rowDir) : 1,
			isStage,
			stageW: Number(item.stageW) || (isStage ? cols : 0),
			stageH: Number(item.stageH) || (isStage ? rows : 0),
			rowLabels: Array.isArray(item.rowLabels) ? item.rowLabels : [],
			colLabels: Array.isArray(item.colLabels) ? item.colLabels : [],
			// 座位标签 [{row,col,tags:[标签id]}]，稀疏只含有标签的座位；标签定义在 Concert.seat_tags
			seatTags: Array.isArray(item.seatTags) ? item.seatTags : [],
			// 无效座位 [{row,col}] 稀疏数组：管理员标记的不可选座位（如过道/损坏位）
			invalidSeats: Array.isArray(item.invalidSeats) ? item.invalidSeats : []
		};
	});
	areas.sort((a, b) => a.sort - b.sort);
	return areas;
}

// 由分区包围盒计算画布尺寸（单位：格），与 concert-admin 保持一致
function computeCanvas(areas) {
	let canvasW = 0;
	let canvasH = 0;
	(areas || []).forEach(area => {
		// 竖排分区（rowDir=3/4）显示宽高转置，与 concert-admin 保持一致
		const vertical = Number(area.rowDir) >= 3;
		const w = area.isStage ? (Number(area.stageW) || 0) : (vertical ? (Number(area.rows) || 0) : (Number(area.cols) || 0));
		const h = area.isStage ? (Number(area.stageH) || 0) : (vertical ? (Number(area.cols) || 0) : (Number(area.rows) || 0));
		canvasW = Math.max(canvasW, (Number(area.gridX) || 0) + w);
		canvasH = Math.max(canvasH, (Number(area.gridY) || 0) + h);
	});
	
	return { canvasW: Math.ceil(canvasW), canvasH: Math.ceil(canvasH) };
}

// 分页取全量（云函数传统 API 的 get() 有默认条数限制）
async function getAllByPage(where, field, pageSize = 500, maxRounds = 40) {
	const out = [];
	let page = 0;
	
	while (page < maxRounds) {
		let query = db.collection(SELECT_COLLECTION).where(where);
		if (field) query = query.field(field);
		const res = await query.skip(page * pageSize).limit(pageSize).get();
		const list = res.data || [];
		out.push(...list);
		if (list.length < pageSize) break;
		page++;
	}
	
	return out;
}

exports.main = async (event, context) => {
	const { action } = event;
	
	switch (action) {
		case 'getSeatMap':
			return await getSeatMap(event);
		case 'getRoster':
			return await getRoster(event);
		case 'submit':
			return await submit(event);
		case 'releaseMine':
			return await releaseMine(event);
		case 'releaseAny':
			return await releaseAny(event);
		case 'updateRemark':
			return await updateRemark(event);
		case 'setSeatTags':
			return await setSeatTags(event);
		default:
			return { code: -1, message: '未知的操作类型' };
	}
};

// 读取座位图
async function getSeatMap(event) {
	try {
		const { concertId, userId = '' } = event;
		
		if (!concertId) {
			return { code: -1, message: '缺少演唱会ID' };
		}
		
		const concertRes = await db.collection('Concert').doc(concertId).get();
		const concert = concertRes.data && concertRes.data[0];
		if (!concert) {
			return { code: -1, message: '演唱会不存在' };
		}
		
		if (!concert.seat_enabled) {
			return { code: 0, message: '本场次不开放选座', data: { seatEnabled: false, areas: [], taken: [], mySeats: [] } };
		}
		
		const areas = await fetchAreas(concertId);
		
		// 座位表被清空（管理员一键删除全部分区）时给出明确空态，避免展示空选座图
		if (areas.length === 0) {
			return { code: 0, message: '本场次座位表未配置，暂不可选座', data: { seatEnabled: false, areas: [], taken: [], mySeats: [] } };
		}
		
		const canvas = computeCanvas(areas);
		// 可售容量 = 行列总数 - 无效座位（无效座不可选，不计入分区/全场总数）
		const capacity = areas.reduce((sum, item) => {
			const inv = Array.isArray(item.invalidSeats) ? item.invalidSeats.length : 0;
			return sum + Math.max(item.rows * item.cols - inv, 0);
		}, 0);
		
		const isAdmin = await isAdminUser(userId);
		const noSeatMode = concert.no_seat_mode === true;
		const selections = await getAllByPage({ concertId }, { areaId: true, row: true, col: true, userId: true, remark: true, nickname: true, seatLabel: true, assign_no: true });
		const areaMap = {};
		areas.forEach(item => { areaMap[item._id] = item; });
		
		// 分区/全场已选统计（含所有人），备注为自愿公开内容，他人座位仅返回备注不返回昵称头像
		const selectedByArea = {};
		selections.forEach(item => {
			selectedByArea[item.areaId] = (selectedByArea[item.areaId] || 0) + 1;
		});
		
		// 他人占座默认只返回坐标与备注，避免泄露个人信息；管理员额外返回昵称用于代为释放；
		// 无座模式下普通用户不渲染格子，真实行列坐标不下发（仅逐区统计可见）
		const taken = noSeatMode && !isAdmin ? [] : selections
			.filter(item => item.userId !== userId)
			.map(item => {
				const seat = { areaId: item.areaId, row: item.row, col: item.col, remark: item.remark || '' };
				if (isAdmin) {
					seat.nickname = item.nickname || '';
					seat.ownerId = item.userId || '';
				}
				
				return seat;
			});
		// 我的座位始终下发（含本人坐标供释放）；无座模式下展示文本改用区内分配号
		const mySeats = selections
			.filter(item => item.userId === userId)
			.map(item => {
				const area = areaMap[item.areaId] || {};
				const assignNo = Number(item.assign_no) || 0;
				const label = noSeatMode
					? (assignNo > 0 ? buildAnonLabel(area, assignNo) : (item.seatLabel || area.name || ''))
					: (item.seatLabel || '');
				
				return { areaId: item.areaId, row: item.row, col: item.col, seatLabel: label, assignNo, remark: item.remark || '' };
			});
		
		return {
			code: 0,
			message: '获取成功',
			data: {
				seatEnabled: true,
				concert: {
					_id: concert._id,
					type: concert.type || '',
					title: concert.ychTheme || concert.Session || concert.time || '未命名场次',
					venue: concert.yhcTheme || '',
					session: concert.Session || '',
					time: concert.time || '',
					address: concert.address || ''
				},
				maxSeatsPerUser: Number(concert.max_seats_per_user) || 0,
				seatVersion: Number(concert.seat_version) || 1,
				// 管理员配置的座位状态配色；空对象表示前端用内置默认
				seatColors: concert.seat_colors || {},
				// 座位标签定义 [{id,name,color}]，前端渲染座位圆点与筛选栏
				seatTags: Array.isArray(concert.seat_tags) ? concert.seat_tags : [],
				// 隐藏无效座位开关：开启后前端不渲染未被占用的无效位
				hideInvalidSeats: concert.hide_invalid_seats === true,
				// 无座模式：前端隐藏格子与座位号，只按区选票
				noSeatMode,
				totalSelected: selections.length,
				totalCapacity: capacity,
				canvasW: canvas.canvasW,
				canvasH: canvas.canvasH,
				areas: areas.map(item => Object.assign({}, item, { selected: selectedByArea[item._id] || 0 })),
				taken,
				mySeats,
				isAdmin
			}
		};
	} catch (err) {
		console.error('获取座位图失败:', err);
		return { code: -1, message: '获取座位图失败：' + err.message };
	}
}

// 名单预览：返回全部占座人的昵称+备注，供 Excel 排版预览页使用。
// 昵称与备注都是选座时自愿公开的信息（未设昵称者被引导在备注填写常用昵称或匿名），
// 与 getSeatMap 的隐私策略不同：本接口专为“方便大家预览相认”的产品需求服务。
async function getRoster(event) {
	try {
		const { concertId, userId = '' } = event;
		
		if (!concertId) {
			return { code: -1, message: '缺少演唱会ID' };
		}
		
		const concertRes = await db.collection('Concert').doc(concertId).get();
		const concert = concertRes.data && concertRes.data[0];
		if (!concert) {
			return { code: -1, message: '演唱会不存在' };
		}
		
		if (!concert.seat_enabled) {
			return { code: 0, message: '本场次不开放选座', data: { seatEnabled: false, areas: [], seats: [] } };
		}
		
		const areas = await fetchAreas(concertId);
		if (areas.length === 0) {
			return { code: 0, message: '本场次座位表未配置', data: { seatEnabled: false, areas: [], seats: [] } };
		}
		
		const areaMap = {};
		areas.forEach(item => { areaMap[item._id] = item; });
		// 名单页容量同样扣除无效座位
		const capacity = areas.reduce((sum, item) => {
			const inv = Array.isArray(item.invalidSeats) ? item.invalidSeats.length : 0;
			return sum + Math.max(item.rows * item.cols - inv, 0);
		}, 0);
		
		const selections = await getAllByPage({ concertId }, { areaId: true, row: true, col: true, userId: true, remark: true, nickname: true, seatLabel: true, assign_no: true, createTime: true });
		
		const isAdmin = await isAdminUser(userId);
		const noSeatMode = concert.no_seat_mode === true;
		const selectedByArea = {};
		const seats = selections.map(item => {
			selectedByArea[item.areaId] = (selectedByArea[item.areaId] || 0) + 1;
			const area = areaMap[item.areaId];
			const assignNo = Number(item.assign_no) || 0;
			// 无座模式：非管理员只看到「区名 + 区内分配号」，真实行列坐标不下发
			if (noSeatMode && !isAdmin) {
				return {
					areaId: item.areaId,
					row: 0,
					col: 0,
					seatLabel: assignNo > 0 ? buildAnonLabel(area || {}, assignNo) : (item.seatLabel || (area ? area.name : '') || ''),
					assignNo,
					nickname: item.nickname || '',
					remark: item.remark || '',
					mine: !!userId && item.userId === userId,
					createTime: item.createTime || 0
				};
			}
			
			return {
				areaId: item.areaId,
				row: item.row,
				col: item.col,
				seatLabel: item.seatLabel || (area ? buildSeatLabel(area, item.row, item.col) : `${item.row}排${item.col}号`),
				assignNo,
				nickname: item.nickname || '',
				remark: item.remark || '',
				mine: !!userId && item.userId === userId,
				createTime: item.createTime || 0
			};
		});
		
		return {
			code: 0,
			message: '获取成功',
			data: {
				seatEnabled: true,
				concert: {
					_id: concert._id,
					title: concert.ychTheme || concert.Session || concert.time || '未命名场次',
					venue: concert.yhcTheme || '',
					session: concert.Session || '',
					time: concert.time || ''
				},
				seatColors: concert.seat_colors || {},
				// 座位标签定义 [{id,name,color}]，预览页在单元格右下角渲染标签圆点
				seatTags: Array.isArray(concert.seat_tags) ? concert.seat_tags : [],
				// 无座模式：预览页改按分区列表展示票号；isAdmin 决定后端是否已遮蔽坐标
				noSeatMode,
				isAdmin,
				totalSelected: selections.length,
				totalCapacity: capacity,
				areas: areas.map(item => Object.assign({}, item, { selected: selectedByArea[item._id] || 0 })),
				seats
			}
		};
	} catch (err) {
		console.error('获取座位名单失败:', err);
		return { code: -1, message: '获取座位名单失败：' + err.message };
	}
}

// 提交选座
async function submit(event) {
	const insertedIds = [];
	
	// 任一步失败都回滚本次已写入的座位，保证整批原子
	const rollback = async () => {
		for (const id of insertedIds) {
			try {
				await db.collection(SELECT_COLLECTION).doc(id).remove();
			} catch (err) {
				console.error('回滚座位失败:', id, err);
			}
		}
		insertedIds.length = 0;
	};
	
	try {
		const { concertId, seats = [], seatVersion, userId, remark = '' } = event;
		
		if (!userId) {
			return { code: 401, message: '请先登录后再选座' };
		}
		
		// 整批备注仅作旧版客户端兼容回退；新版逐座位携带 seats[i].remark
		const fallbackRemark = String(remark || '').trim().slice(0, 100);
		if (!concertId) {
			return { code: -1, message: '缺少演唱会ID' };
		}
		if (!Array.isArray(seats) || seats.length === 0) {
			return { code: -1, message: '请先选择座位' };
		}
		if (seats.length > 100) {
			return { code: -1, message: '一次最多提交 100 个座位' };
		}
		
		const concertRes = await db.collection('Concert').doc(concertId).get();
		const concert = concertRes.data && concertRes.data[0];
		if (!concert) {
			return { code: -1, message: '演唱会不存在' };
		}
		if (!concert.seat_enabled) {
			return { code: -1, message: '本场次不开放选座' };
		}
		
		const currentVersion = Number(concert.seat_version) || 1;
		if (seatVersion && Number(seatVersion) !== currentVersion) {
			return {
				code: 409,
				message: '座位表已更新，请刷新后重新选择',
				data: { reason: 'SEAT_MAP_CHANGED', seatVersion: currentVersion }
			};
		}
		
		// 限流：同一用户 1 分钟内提交次数超限直接拒绝
		const since = Date.now() - 60 * 1000;
		const recent = await db.collection(SELECT_COLLECTION)
			.where({ concertId, userId, createTime: db.command.gte(since) })
			.count();
		if ((recent.total || 0) >= RATE_LIMIT_PER_MINUTE) {
			return { code: 429, message: '操作过于频繁，请稍后再试' };
		}
		
		const areasRes = await db.collection(AREA_COLLECTION).where({ concertId }).get();
		const noSeatMode = concert.no_seat_mode === true;
		// 无座模式需要全量已占记录（含 assign_no）做区内自动分配与票号递增；有座模式维持轻量查询
		const allSelections = noSeatMode
			? await getAllByPage({ concertId }, { areaId: true, row: true, col: true, assign_no: true })
			: [];
		const noSeatAllocMap = {};
		const areaMap = {};
		(areasRes.data || []).forEach(item => {
			// 无效座位坐标集：key 为 row-col，提交时服务端拦截
			const invSet = {};
			(Array.isArray(item.invalidSeats) ? item.invalidSeats : []).forEach(s => {
				if (s && s.row && s.col) invSet[`${s.row}-${s.col}`] = true;
			});
			areaMap[item._id] = {
				_id: item._id,
				name: item.name,
				rows: Number(item.rows) || 0,
				cols: Number(item.cols) || 0,
				rowLabelType: Number(item.rowLabelType) || 1,
				price: Number(item.price) || 0,
				isStage: !!item.isStage,
				rowLabels: Array.isArray(item.rowLabels) ? item.rowLabels : [],
				colLabels: Array.isArray(item.colLabels) ? item.colLabels : [],
				invalidSet: invSet,
				invalidCount: Object.keys(invSet).length
			};
			if (noSeatMode && !item.isStage) {
				noSeatAllocMap[item._id] = buildAreaAlloc(areaMap[item._id], allSelections);
			}
		});
		if (Object.keys(areaMap).length === 0) {
			return { code: -1, message: '座位表未配置，请联系管理员' };
		}
		
		// 归一化并校验坐标边界、去重；无座模式下 row/col 非正数视为「只选票区」，由服务端自动分配
		const seen = {};
		const wanted = [];
		for (const item of seats) {
			const area = areaMap[item.areaId];
			const row = parseInt(item.row);
			const col = parseInt(item.col);
			
			if (!area) {
				return { code: -1, message: '分区不存在或座位表已变更，请刷新后重选' };
			}
			if (area.isStage) {
				return { code: -1, message: '舞台/装饰区不可选座' };
			}
			let finalRow = row;
			let finalCol = col;
			let assignNo = 0;
			if (noSeatMode && !(row >= 1) && !(col >= 1)) {
				const alloc = noSeatAllocMap[area._id];
				const free = allocSeat(area, alloc);
				if (!free) {
					return { code: -1, message: `「${area.name}」票位已领完，请选择其他分区或稍后再试` };
				}
				alloc.usedSet[`${free.row}-${free.col}`] = true;
				alloc.maxAssign += 1;
				assignNo = alloc.maxAssign;
				finalRow = free.row;
				finalCol = free.col;
			}
			if (!(finalRow >= 1 && finalRow <= area.rows) || !(finalCol >= 1 && finalCol <= area.cols)) {
				return { code: -1, message: `座位坐标超出「${area.name}」范围（${area.rows}排 ${area.cols}列）` };
			}
			// 管理员标记的无效座位不可选（不信任前端置灰，服务端二次拦截）
			if (area.invalidSet[`${finalRow}-${finalCol}`]) {
				return { code: -1, message: `座位 ${buildSeatLabel(area, finalRow, finalCol)} 已被设为无效，请刷新座位图后重选` };
			}
			
			const key = seatKey(area._id, finalRow, finalCol);
			if (seen[key]) continue;
			seen[key] = true;
			// 每个座位独立备注（选填，最长 100 字）；旧版客户端不带 item.remark 时回退整批备注
			const seatRemark = (item.remark == null ? fallbackRemark : String(item.remark).trim()).slice(0, 100);
			wanted.push({ areaId: area._id, row: finalRow, col: finalCol, area, remark: seatRemark, assignNo });
		}
		
		// 幂等：属于自己的座位视为已选成功，不重复写入
		const mineRes = await getAllByPage({ concertId, userId }, { areaId: true, row: true, col: true, seatLabel: true, assign_no: true, remark: true });
		const mineSet = {};
		const mineMap = {};
		mineRes.forEach(item => {
			const key = seatKey(item.areaId, item.row, item.col);
			mineSet[key] = true;
			mineMap[key] = item;
		});
		const alreadyMine = wanted.filter(item => !!mineSet[seatKey(item.areaId, item.row, item.col)]);
		const fresh = wanted.filter(item => !mineSet[seatKey(item.areaId, item.row, item.col)]);
		
		const maxPerUser = Number(concert.max_seats_per_user) || 0;
		if (maxPerUser > 0 && mineRes.length + fresh.length > maxPerUser) {
			return {
				code: -1,
				message: `最多可选 ${maxPerUser} 个座位，您已选 ${mineRes.length} 个`,
				data: { reason: 'OVER_LIMIT', max: maxPerUser, owned: mineRes.length }
			};
		}
		
		let successSeats = alreadyMine.map(item => {
			const rec = mineMap[seatKey(item.areaId, item.row, item.col)] || {};
			const recAssign = Number(rec.assign_no) || 0;
			// 无座模式：展示文本用「区名 + 区内分配号」，不暴露真实排/列
			const label = noSeatMode
				? (recAssign > 0 ? buildAnonLabel(item.area, recAssign) : (rec.seatLabel || buildAnonLabel(item.area, 0)))
				: (rec.seatLabel || buildSeatLabel(item.area, item.row, item.col));
			
			return {
				areaId: item.areaId,
				row: item.row,
				col: item.col,
				seatLabel: label,
				assignNo: recAssign,
				remark: rec.remark || '',
				price: item.area.price
			};
		});
		
		if (fresh.length > 0) {
			// 先查：提交前重新拉取已占集合，尽量缩小并发窗口（无座模式复用自动分配前的全量查询）
			const takenRows = noSeatMode ? allSelections : await getAllByPage({ concertId }, { areaId: true, row: true, col: true });
			const takenSet = {};
			takenRows.forEach(item => { takenSet[seatKey(item.areaId, item.row, item.col)] = true; });
			
			const conflicts = fresh.filter(item => !!takenSet[seatKey(item.areaId, item.row, item.col)]);
			if (conflicts.length > 0) {
				return {
					code: 409,
					message: '部分座位已被他人选择，本次未提交',
					data: {
						reason: 'SEAT_TAKEN',
						failed: conflicts.map(item => ({
							areaId: item.areaId,
							row: item.row,
							col: item.col,
							seatLabel: noSeatMode ? buildAnonLabel(item.area, item.assignNo) : buildSeatLabel(item.area, item.row, item.col),
							reason: 'TAKEN'
						}))
					}
				};
			}
			
			// 后写：逐条写入，失败即整批回滚
			const userRes = await db.collection('user-info').doc(userId).get();
			const user = (userRes.data && userRes.data[0]) || {};
			const nickname = user.nickName || '';
			const avatar = user.avatarUrl || '';
			const now = Date.now();
			
			for (const item of fresh) {
				const seatLabel = noSeatMode ? buildAnonLabel(item.area, item.assignNo) : buildSeatLabel(item.area, item.row, item.col);
				const addRes = await db.collection(SELECT_COLLECTION).add({
					concertId,
					areaId: item.areaId,
					row: item.row,
					col: item.col,
					seatLabel,
					// 无座模式下的区内分配号（对用户展示的票号）；有座模式写 0
					assign_no: noSeatMode ? item.assignNo : 0,
					remark: item.remark,
					userId,
					nickname,
					avatar,
					source: 1,
					createTime: now
				});
				insertedIds.push(addRes.id);
				successSeats.push({
					areaId: item.areaId,
					row: item.row,
					col: item.col,
					seatLabel,
					assignNo: item.assignNo,
					remark: item.remark,
					price: item.area.price
				});
			}
		}
		
		if (successSeats.length === 0) {
			return { code: -1, message: '请先选择座位' };
		}
		
		const totalAmount = successSeats.reduce((sum, item) => sum + (Number(item.price) || 0), 0);
		
		return {
			code: 0,
			message: noSeatMode ? '选票成功' : '选座成功',
			data: {
				successSeats,
				addedCount: fresh.length,
				totalAmount: Number(totalAmount.toFixed(2)),
				seatVersion: currentVersion,
				seatLabels: successSeats.map(item => item.seatLabel).join(',')
			}
		};
	} catch (err) {
		console.error('选座提交失败:', err);
		await rollback();
		return { code: -1, message: '选座失败，请重试：' + err.message };
	}
}

// 修改已选座位的备注：本人或管理员可操作（不信任前端角色，服务端二次校验）
async function updateRemark(event) {
	try {
		const { concertId, seat = {}, remark = '', userId } = event;
		
		if (!userId) {
			return { code: 401, message: '请先登录后再操作' };
		}
		if (!concertId || !seat.areaId) {
			return { code: -1, message: '参数不完整' };
		}
		const row = parseInt(seat.row);
		const col = parseInt(seat.col);
		if (!(row >= 1) || !(col >= 1)) {
			return { code: -1, message: '座位参数不正确' };
		}
		const remarkText = String(remark || '').trim().slice(0, 100);
		
		const res = await db.collection(SELECT_COLLECTION)
			.where({ concertId, areaId: seat.areaId, row, col })
			.limit(10)
			.get();
		const docs = res.data || [];
		if (docs.length === 0) {
			return { code: -1, message: '该座位还没有选座记录' };
		}
		
		const isAdmin = await isAdminUser(userId);
		let updated = 0;
		for (const doc of docs) {
			// 普通用户只能改自己的；管理员不带 userId 条件即可改任意人
			if (doc.userId !== userId && !isAdmin) continue;
			await db.collection(SELECT_COLLECTION).doc(doc._id).update({ remark: remarkText });
			updated++;
		}
		if (updated === 0) {
			return { code: 403, message: '只能修改自己的座位备注' };
		}
		
		return { code: 0, message: '备注已更新', data: { updated, remark: remarkText } };
	} catch (err) {
		console.error('修改座位备注失败:', err);
		return { code: -1, message: '备注保存失败，请重试：' + err.message };
	}
}

// 修改已选座位的标签：本人可改自己的，管理员可改任意人的（服务端二次校验角色）
// 标签必须在管理员定义范围内，每座最多 3 个；清空标签则移除该条目
async function setSeatTags(event) {
	try {
		const { concertId, seat = {}, tags = [], userId } = event;
		
		if (!userId) {
			return { code: 401, message: '请先登录后再操作' };
		}
		if (!concertId || !seat.areaId) {
			return { code: -1, message: '参数不完整' };
		}
		const row = parseInt(seat.row);
		const col = parseInt(seat.col);
		if (!(row >= 1) || !(col >= 1)) {
			return { code: -1, message: '座位参数不正确' };
		}
		
		// 座位必须有人占用；普通用户只能改自己的，管理员可改任意人的
		const selRes = await db.collection(SELECT_COLLECTION)
			.where({ concertId, areaId: seat.areaId, row, col })
			.limit(10)
			.get();
		const selDocs = selRes.data || [];
		if (selDocs.length === 0) {
			return { code: -1, message: '该座位还没有人选座' };
		}
		const isMine = selDocs.some(doc => doc.userId === userId);
		if (!isMine) {
			const isAdmin = await isAdminUser(userId);
			if (!isAdmin) {
				return { code: 403, message: '只能修改自己已选座位的标签' };
			}
		}
		const concertRes = await db.collection('Concert').doc(concertId).get();
		const concert = concertRes.data && concertRes.data[0];
		if (!concert) {
			return { code: -1, message: '演唱会不存在' };
		}
		const defs = Array.isArray(concert.seat_tags) ? concert.seat_tags : [];
		const validMap = {};
		defs.forEach(t => { if (t && t.id) validMap[String(t.id)] = true; });
		
		// 去重 + 只保留合法标签 + 每座最多 3 个
		const nextTags = [];
		(Array.isArray(tags) ? tags : []).forEach(id => {
			const key = String(id || '');
			if (validMap[key] && nextTags.indexOf(key) === -1 && nextTags.length < 3) nextTags.push(key);
		});
		
		const areaRes = await db.collection(AREA_COLLECTION).doc(seat.areaId).get();
		const area = areaRes.data && areaRes.data[0];
		if (!area) {
			return { code: -1, message: '分区不存在' };
		}
		
		const list = Array.isArray(area.seatTags)
			? area.seatTags.map(item => ({ row: item.row, col: item.col, tags: Array.isArray(item.tags) ? item.tags.slice() : [] }))
			: [];
		const hitIndex = list.findIndex(item => Number(item.row) === row && Number(item.col) === col);
		if (nextTags.length === 0) {
			if (hitIndex > -1) list.splice(hitIndex, 1);
		} else if (hitIndex > -1) {
			list[hitIndex].tags = nextTags;
		} else {
			list.push({ row, col, tags: nextTags });
		}
		
		await db.collection(AREA_COLLECTION).doc(seat.areaId).update({ seatTags: list });
		
		return { code: 0, message: '标签已更新', data: { tags: nextTags } };
	} catch (err) {
		console.error('修改座位标签失败:', err);
		return { code: -1, message: '标签保存失败，请重试：' + err.message };
	}
}

// 释放自己的已选座位（仅限本人，保存后可修改）
async function releaseMine(event) {
	try {
		const { concertId, seats = [], userId } = event;
		
		if (!userId) {
			return { code: 401, message: '请先登录后再操作' };
		}
		if (!concertId) {
			return { code: -1, message: '缺少演唱会ID' };
		}
		if (!Array.isArray(seats) || seats.length === 0) {
			return { code: -1, message: '缺少要释放的座位' };
		}
		if (seats.length > 100) {
			return { code: -1, message: '一次最多释放 100 个座位' };
		}
		
		let removed = 0;
		const released = [];
		
		for (const item of seats) {
			const row = parseInt(item.row);
			const col = parseInt(item.col);
			if (!item.areaId || !(row >= 1) || !(col >= 1)) continue;
			
			// 限定 userId，只能释放自己的座位
			const res = await db.collection(SELECT_COLLECTION)
				.where({ concertId, userId, areaId: item.areaId, row, col })
				.get();
			
			for (const doc of (res.data || [])) {
				await db.collection(SELECT_COLLECTION).doc(doc._id).remove();
				removed++;
				released.push({ areaId: item.areaId, row, col });
			}
		}
		
		return {
			code: 0,
			message: `已释放 ${removed} 个座位`,
			data: { removed, released }
		};
	} catch (err) {
		console.error('释放座位失败:', err);
		return { code: -1, message: '释放座位失败，请重试：' + err.message };
	}
}

// 管理员释放任意人的座位（服务端校验管理员身份，不限 userId）
async function releaseAny(event) {
	try {
		const { concertId, seats = [], userId } = event;

		if (!userId) {
			return { code: 401, message: '请先登录后再操作' };
		}
		if (!(await isAdminUser(userId))) {
			return { code: 403, message: '无管理员权限' };
		}
		if (!concertId) {
			return { code: -1, message: '缺少演唱会ID' };
		}
		if (!Array.isArray(seats) || seats.length === 0) {
			return { code: -1, message: '缺少要释放的座位' };
		}
		if (seats.length > 100) {
			return { code: -1, message: '一次最多释放 100 个座位' };
		}

		// 先取分区名称，拼更明确的确认文案
		const areasRes = await db.collection(AREA_COLLECTION).where({ concertId }).get();
		const areaNameMap = {};
		(areasRes.data || []).forEach(item => { areaNameMap[item._id] = item.name; });

		let removed = 0;
		const released = [];

		for (const item of seats) {
			const row = parseInt(item.row);
			const col = parseInt(item.col);
			if (!item.areaId || !(row >= 1) || !(col >= 1)) continue;

			// 不带 userId 条件，因此可以释放本场次内任何人的座位
			const res = await db.collection(SELECT_COLLECTION)
				.where({ concertId, areaId: item.areaId, row, col })
				.limit(50)
				.get();

			for (const doc of (res.data || [])) {
				await db.collection(SELECT_COLLECTION).doc(doc._id).remove();
				removed++;
				released.push({
					areaId: item.areaId,
					row,
					col,
					key: seatKey(item.areaId, row, col),
					seatLabel: doc.seatLabel || buildSeatLabel({ name: areaNameMap[item.areaId] || '' }, row, col),
					nickname: doc.nickname || '',
					ownerId: doc.userId || ''
				});
			}
		}

		return {
			code: 0,
			message: `已释放 ${removed} 个座位`,
			data: { removed, released }
		};
	} catch (err) {
		console.error('管理员释放座位失败:', err);
		return { code: -1, message: '释放座位失败，请重试：' + err.message };
	}
}
