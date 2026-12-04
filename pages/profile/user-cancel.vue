<template>
	<view class="page-container">
		<view v-if="!isSuper" class="forbidden">
			<uni-icons type="info" size="40" color="#ef4444"></uni-icons>
			<text>仅超级管理员可访问</text>
		</view>

		<template v-else>
			<!-- 说明 -->
			<view class="tip-card">
				<view class="tip-title">
					<uni-icons type="gear" size="20" color="#ef4444"></uni-icons>
					<text>用户注销管理</text>
				</view>
				<view class="tip-desc">输入目标用户的 userID，可先「查询数据分布」确认各表数据量，再选择执行的操作。所有变更操作均不可撤销，请谨慎操作。</view>
			</view>

			<!-- userID 输入 -->
			<view class="input-card">
				<view class="label">用户 userID</view>
				<input class="uid-input" v-model="userId" placeholder="请输入用户的 userID" />
				<button class="query-btn" :disabled="statsLoading" @click="doQuery">
					{{ statsLoading ? '查询中...' : '查询数据分布' }}
				</button>
			</view>

			<!-- 查询结果 -->
			<view v-if="stats" class="stats-card">
				<view class="stats-title">
					<uni-icons type="info" size="18" color="#8b5cf6"></uni-icons>
					<text>数据分布（共 {{ stats.total }} 条）</text>
				</view>
				<view class="user-status">
					<text class="us-item">账号：{{ stats.exists ? ('存在' + (stats.nickName ? '（' + stats.nickName + '）' : '')) : '不存在' }}</text>
					<text class="us-item" :class="{ danger: stats.blacklisted }">黑名单：{{ stats.blacklisted ? '已拉黑' : '未拉黑' }}</text>
				</view>
				<view class="stats-list">
					<view class="stats-row" v-for="(cnt, name) in stats.summary" :key="name">
						<text class="stats-name">{{ name }}</text>
						<text class="stats-num" :class="{ zero: cnt === 0 }">{{ cnt }}</text>
					</view>
				</view>
			</view>

			<!-- 操作区 -->
			<view class="action-card">
				<view class="action-item" @click="doClearData">
					<view class="action-icon">🧹</view>
					<view class="action-body">
						<view class="action-name">清空用户数据</view>
						<view class="action-desc">删除该用户在收藏/杯蜜/互换/记账/问答/选座/见面/待办等业务表中的数据（保留账号）</view>
					</view>
					<uni-icons type="right" size="18" color="#c0c4cc"></uni-icons>
				</view>

				<view class="action-item" @click="doDeregister">
					<view class="action-icon">🚪</view>
					<view class="action-body">
						<view class="action-name">注销用户</view>
						<view class="action-desc">从 user-info 中删除该账号，注销后需提醒用户清除缓存</view>
					</view>
					<uni-icons type="right" size="18" color="#c0c4cc"></uni-icons>
				</view>

				<view class="action-item" @click="doBlacklist">
					<view class="action-icon">⛔</view>
					<view class="action-body">
						<view class="action-name">拉黑用户</view>
						<view class="action-desc">将该用户的微信 openid 加入黑名单，禁止其登录与注册</view>
					</view>
					<uni-icons type="right" size="18" color="#c0c4cc"></uni-icons>
				</view>
			</view>

			<!-- 结果 -->
			<view v-if="resultText" class="result-card">
				<view class="result-title">执行结果</view>
				<text class="result-text">{{ resultText }}</text>
			</view>
		</template>
	</view>
</template>

<script>
	import { isSuperAdmin } from '@/common/js/permission.js'

	export default {
		data() {
			return {
				userId: '',
				userInfo: {},
				isSuper: false,
				resultText: '',
				stats: null,
				statsLoading: false
			}
		},
		onLoad() {
			const userInfoStr = uni.getStorageSync('userInfo')
			if (userInfoStr) {
				this.userInfo = typeof userInfoStr === 'string' ? JSON.parse(userInfoStr) : userInfoStr
			}
			this.isSuper = isSuperAdmin(this.userInfo)
			if (!this.isSuper) {
				uni.showModal({
					title: '提示',
					content: '仅超级管理员可访问',
					showCancel: false,
					success: () => uni.navigateBack()
				})
			}
		},
		methods: {
			checkUserId() {
				const id = (this.userId || '').trim()
				if (!id) {
					uni.showToast({ title: '请输入 userID', icon: 'none' })
					return ''
				}
				return id
			},

			// 查询用户在各表的数据分布
			doQuery() {
				const id = this.checkUserId()
				if (!id) return
				this.statsLoading = true
				uniCloud.callFunction({
					name: 'user-cancel',
					data: { action: 'queryStats', userId: id, userInfo: this.userInfo }
				}).then((res) => {
					const ret = res.result || {}
					if (ret.code === 200) {
						this.stats = ret.data
					} else {
						uni.showToast({ title: ret.message || '查询失败', icon: 'none' })
					}
				}).catch(() => {
					uni.showToast({ title: '网络异常', icon: 'none' })
				}).finally(() => {
					this.statsLoading = false
				})
			},

			// 统一调用云函数
			callCancel(action, confirmText) {
				const id = this.checkUserId()
				if (!id) return
				uni.showModal({
					title: '二次确认',
					content: confirmText,
					confirmColor: '#ef4444',
					success: (r) => {
						if (!r.confirm) return
						uni.showLoading({ title: '处理中...', mask: true })
						uniCloud.callFunction({
							name: 'user-cancel',
							data: { action, userId: id, userInfo: this.userInfo }
						}).then((res) => {
							uni.hideLoading()
							const ret = res.result || {}
							if (ret.code === 200) {
								this.resultText = this.buildResult(action, ret)
								uni.showToast({ title: '操作成功', icon: 'success' })
							} else {
								uni.showModal({ title: '操作失败', content: ret.message || '未知错误', showCancel: false })
							}
						}).catch(() => {
							uni.hideLoading()
							uni.showToast({ title: '网络异常', icon: 'none' })
						})
					}
				})
			},

			buildResult(action, ret) {
				if (action === 'clearData' && ret.data && ret.data.summary) {
					const s = ret.data.summary
					const lines = Object.keys(s).map(k => `${k}：${s[k]} 条`)
					return `共清空 ${ret.data.total} 条数据\n` + lines.join('\n')
				}
				return ret.message || '操作成功'
			},

			doClearData() {
				this.callCancel('clearData', `确定清空用户 ${this.userId} 的全部业务数据？此操作不可恢复（账号仍保留）。`)
			},
			doDeregister() {
				this.callCancel('deregister', `确定注销用户 ${this.userId}？将从 user-info 删除该账号，请提醒用户清除缓存。`)
			},
			doBlacklist() {
				this.callCancel('blacklist', `确定拉黑用户 ${this.userId}？其微信将无法再登录/注册。`)
			}
		}
	}
</script>

<style lang="scss">
.page-container {
	min-height: 100vh;
	background: linear-gradient(180deg, #cff8f5 0%, #e6cffc 100%);
	padding: 24rpx;
	box-sizing: border-box;
}

.forbidden {
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: 20rpx;
	padding: 200rpx 0;
	color: #ef4444;
	font-size: 30rpx;
}

.tip-card, .input-card, .action-card, .result-card {
	background: rgba(255, 255, 255, 0.95);
	border-radius: 24rpx;
	padding: 30rpx;
	margin-bottom: 24rpx;
	box-shadow: 0 4rpx 20rpx rgba(0, 0, 0, 0.08);
}

.tip-card {
	.tip-title {
		display: flex;
		align-items: center;
		gap: 12rpx;
		font-size: 32rpx;
		font-weight: bold;
		color: #ef4444;
		margin-bottom: 16rpx;
	}
	.tip-desc {
		font-size: 26rpx;
		color: #6b7280;
		line-height: 1.6;
	}
}

.input-card {
	.label {
		font-size: 28rpx;
		color: #374151;
		font-weight: 600;
		margin-bottom: 16rpx;
	}
	.uid-input {
		width: 100%;
		height: 84rpx;
		padding: 0 24rpx;
		background: #f8f9fa;
		border: 2rpx solid #e5e7eb;
		border-radius: 12rpx;
		font-size: 28rpx;
		box-sizing: border-box;
	}
	.query-btn {
		margin-top: 20rpx;
		width: 100%;
		height: 80rpx;
		line-height: 80rpx;
		background: linear-gradient(135deg, #8b5cf6 0%, #a78bfa 100%);
		color: #fff;
		border-radius: 40rpx;
		font-size: 28rpx;
		font-weight: 600;
		border: none;
		box-shadow: 0 6rpx 16rpx rgba(139, 92, 246, 0.3);
		&::after { border: none; }
		&[disabled] { opacity: 0.6; }
	}
}

.stats-card {
	.stats-title {
		display: flex;
		align-items: center;
		gap: 10rpx;
		font-size: 30rpx;
		font-weight: bold;
		color: #8b5cf6;
		margin-bottom: 16rpx;
	}
	.user-status {
		display: flex;
		flex-wrap: wrap;
		gap: 24rpx;
		padding: 16rpx 20rpx;
		background: #f5f3ff;
		border-radius: 12rpx;
		margin-bottom: 20rpx;
		.us-item {
			font-size: 26rpx;
			color: #374151;
			&.danger { color: #ef4444; font-weight: 600; }
		}
	}
	.stats-list {
		.stats-row {
			display: flex;
			justify-content: space-between;
			align-items: center;
			padding: 18rpx 8rpx;
			border-bottom: 1rpx solid #f0f0f0;
			&:last-child { border-bottom: none; }
			.stats-name {
				font-size: 26rpx;
				color: #6b7280;
			}
			.stats-num {
				font-size: 28rpx;
				font-weight: 600;
				color: #ef4444;
				&.zero { color: #c0c4cc; font-weight: 400; }
			}
		}
	}
}

.action-card {
	padding: 12rpx 30rpx;
	.action-item {
		display: flex;
		align-items: center;
		padding: 28rpx 0;
		border-bottom: 1rpx solid #f0f0f0;
		&:last-child { border-bottom: none; }
		&:active { opacity: 0.6; }

		.action-icon {
			font-size: 44rpx;
			margin-right: 24rpx;
		}
		.action-body {
			flex: 1;
			.action-name {
				font-size: 30rpx;
				color: #1f2937;
				font-weight: 600;
				margin-bottom: 8rpx;
			}
			.action-desc {
				font-size: 24rpx;
				color: #9ca3af;
				line-height: 1.5;
			}
		}
	}
}

.result-card {
	.result-title {
		font-size: 28rpx;
		font-weight: bold;
		color: #10b981;
		margin-bottom: 16rpx;
	}
	.result-text {
		font-size: 26rpx;
		color: #374151;
		line-height: 1.8;
		white-space: pre-wrap;
		word-break: break-all;
	}
}
</style>
