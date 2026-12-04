'use strict';
const db = uniCloud.database()
const dbCmd = db.command
const collection = db.collection('suggestion')

// 角色常量
const ROLES = {
	SUPER_ADMIN: 's_admin',
	ADMIN: 'admin',
	USER: 'user'
}

/**
 * 检查用户是否有管理员权限
 */
function isAdmin(userInfo) {
	if (!userInfo || !userInfo.role) return false
	return userInfo.role === ROLES.SUPER_ADMIN || userInfo.role === ROLES.ADMIN
}

/**
 * 检查是否超级管理员
 */
function isSuperAdmin(userInfo) {
	return !!userInfo && userInfo.role === ROLES.SUPER_ADMIN
}

exports.main = async (event, context) => {
	const { type, userId, content, id, answer, status, userInfo } = event
	
	// ================= 1. 提交建议 =================
	if (type === 'add') {
		if (!userId || !content) return { code: 400, message: '参数不完整' }
		
		try {
			const res = await collection.add({
				userId,
				content: content.trim(),
				status: 'todo', // 默认待处理
				createTime: new Date().getTime()
			})
			return { code: 200, message: '提交成功', id: res.id }
		} catch (err) {
			return { code: 500, message: `提交失败：${err.message}` }
		}
	} 
	
	// ================= 2. 获取列表 (核心逻辑区分) =================
	else if (type === 'getAll') {
		if (!userId) return { code: 400, message: '没有用户信息' }
		
		try {
			let query = collection
			
			// 使用角色判断权限
			if (isAdmin(userInfo)) {
				// 【管理员视角】：排除软删除，只获取 status 为 'todo' 的数据（兼容历史无 status 字段的数据）
				query = query.where({
					is_deleted: dbCmd.neq(true),
					status: dbCmd.eq('todo').or(dbCmd.exists(false))
				})
			} else {
				// 【普通用户视角】：排除软删除，查看自己提交的，且已经被回复的数据
				query = query.where({
					is_deleted: dbCmd.neq(true),
					userId: userId,
					answer: dbCmd.exists(true).and(dbCmd.neq(null)).and(dbCmd.neq(''))
				})
			}
			
			const res = await query.orderBy('createTime', 'desc').limit(100).get()
			return { code: 200, data: res.data }
		} catch (err) {
			return { code: 500, message: `查询失败：${err.message}` }
		}
	} 
	
	// ================= 3. 管理员回复及修改状态 =================
	else if (type === 'adminReply') {
		// 严格校验管理员权限
		if (!isAdmin(userInfo)) return { code: 403, message: '无权操作' }
		if (!id || (!answer && status === 'Finish')) return { code: 400, message: '参数不完整' }
		
		try {
			await collection.doc(id).update({
				answer: answer.trim(),
				status: status || 'Finish',
				replyTime: new Date().getTime()
			})
			return { code: 200, message: '处理成功' }
		} catch (err) {
			return { code: 500, message: `回复失败：${err.message}` }
		}
	}
	
	// ================= 4. 历史记录（仅超级管理员，分页） =================
	else if (type === 'getHistory') {
		if (!isSuperAdmin(userInfo)) return { code: 403, message: '无权操作' }
		
		try {
			const page = Math.max(Number(event.page) || 0, 0)
			const pageSize = Math.min(Math.max(Number(event.pageSize) || 10, 1), 50)
			
			// 历史 = 已处理（status 存在且不为 'todo'），排除软删除，与待处理列表互补
			const where = {
				is_deleted: dbCmd.neq(true),
				status: dbCmd.exists(true).and(dbCmd.neq('todo'))
			}
			
			const countRes = await collection.where(where).count()
			const total = countRes.total || 0
			const res = await collection
				.where(where)
				.orderBy('createTime', 'desc')
				.skip(page * pageSize)
				.limit(pageSize)
				.get()
			
			const data = res.data || []
			const hasMore = (page + 1) * pageSize < total
			return { code: 200, data, hasMore, total, page, pageSize }
		} catch (err) {
			return { code: 500, message: `查询失败：${err.message}` }
		}
	}
	
	return { code: 400, message: '无效的操作类型' }
};
