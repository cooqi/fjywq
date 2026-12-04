<template>
	<view class="page-container">
		<!-- 未登录状态 -->
		<view class="login-box" v-if="!userInfo._id">
			<view class="login-content">
				<view class="login-title">欢迎使用宇青青宇备忘录</view>
				<view class="login-desc">登录后可以记录你的追星历程，还有更多 surprises 等你来发现</view>
				<view class="agree-row" :class="{ 'agree-row--shake': agreeShake }" @click="toggleAgree">
					<view class="agree-checkbox" :class="{ 'agree-checkbox--checked': agreed }">
						<text v-if="agreed" class="agree-check-icon">✓</text>
					</view>
					<view class="agree-text">登录即青宇99/宇青99，我已阅读并同意<text class="agree-link" @click.stop="goPrivacy">《隐私说明》</text></view>
				</view>
				<button class="login-btn" :class="{ 'login-btn--disabled': !agreed }" @click="getUserInfo">立即登录</button>
			</view>
		</view>
		
		<!-- 已登录状态 -->
		<view class="profile-box" v-else>
			<!-- 用户信息卡片 -->
			<view class="user-card">
				<image class="user-avatar" src="/static/userImg/baby.jpg" mode="aspectFill"></image>
				<view class="user-info">
					<view class="user-name">
                        <view class="user-nick-name" @click="editField('nickName')">{{userInfo.nickName || '杯杯儿'}}</view>
                        <view class="archive-value" @click="editField('loveType')">{{profileData.loveType || '未设置'}}</view>
                        <view class="archive-value" @click="editField('joinTime')">入坑时间：{{profileData.joinTime || '未设置'}}{{joinDays > 0 ? `（${joinDays}天）` : ''}}</view>
                        <view class="archive-value" @click="editField('Province')">所在地：{{profileData.Province || '未设置'}}</view>
                    </view>
				</view>
                
			</view>
			
			<!-- 刷新按钮 -->
			<view class="refresh-btn" @click="refreshUserInfo">
				<uni-icons type="refresh" size="20" color="#8b5cf6"></uni-icons>
				<text>刷新用户信息</text>
			</view>
			
			
			
			<!-- 功能菜单 -->
			<view class="menu-box">
				<view class="menu-item" @click="goToTodo">
					<view class="menu-icon">📝</view>
					<view class="menu-text">我的待办</view>
				</view>
				<view class="menu-item" @click="showMeetTypeDialog">
					<view class="menu-icon">🎤</view>
					<view class="menu-text">点亮双人见面</view>
				</view>
				<view class="menu-item" @click="goToPayRecord">
					<view class="menu-icon">💰</view>
					<view class="menu-text">记账</view>
				</view>
				<view class="menu-item" @click="goToFootprint">
					<view class="menu-icon">🗺️</view>
					<view class="menu-text">足迹</view>
				</view>
				<view class="menu-item" @click="goToSuggestion">
					<view class="menu-icon">💬</view>
					<view class="menu-text">杯杯儿信箱</view>
				</view>
				<view class="menu-item" @click="goToLunTan">
					<view class="menu-icon">ℹ️</view>
					<view class="menu-text">社区论坛</view>
				</view>
			</view>
			
			<!-- 其他信息 -->
			<view class="info-box">
				<view class="info-item" @click="goToConcertAdmin">
					<view class="info-text">演唱会/音乐节/见面会</view>
				</view>
				<view class="info-item" v-if="isSuperAdminFlag" @click="goToUserCancel">
					<view class="info-text info-text-danger">用户注销管理</view>
				</view>
				<view class="info-item" @click="showAbout">
					<view class="info-text">关于我们</view>
				</view>
			</view>
			
			<!-- 版本号 -->
			<view class="version">v19.27.69</view>
		</view>
		<!-- 省份选择弹窗 -->
		<view class="province-mask" v-if="showProvincePopup" @click="showProvincePopup = false"></view>
		<view class="province-popup" v-if="showProvincePopup">
			<view class="province-popup-title">选择所在省份</view>
			<scroll-view scroll-y class="province-scroll">
				<view 
					class="province-option" 
					v-for="(item, idx) in provinceList" 
					:key="idx"
					@click="selectProvince(item)"
				>
					{{item}}
				</view>
			</scroll-view>
		</view>
	</view>
</template>

<script>
	import { hasConcertPermission, backToLoginRedirect, isSuperAdmin } from '@/common/js/permission.js'
	
	export default {
		data() {
			return {
				userInfo: {},
				profileData: {
					joinTime: '',
					loveType: '宇青99',
					wxid: '',
					Province: ''
				},
				meetCount: 0,
				firstMeetInfo: '',
				todoCount: 0,
				joinDays: 0, // 入坑天数
				canManageConcert: false, // 是否有演唱会管理权限
				isSuperAdminFlag: false, // 是否超级管理员（控制用户注销入口）
				agreed: false, // 是否已勾选同意隐私说明
				agreeShake: false, // 未勾选时点击登录的抖动提示
				showProvincePopup: false, // 省份选择弹窗
				provinceList: ['北京','天津','上海','重庆','河北','山西','辽宁','吉林','黑龙江','江苏','浙江','安徽','福建','江西','山东','河南','湖北','湖南','广东','海南','四川','贵州','云南','陕西','甘肃','青海','内蒙古','广西','西藏','宁夏','新疆','香港','澳门','台湾'],
				// 编辑表单数据
				editForm: {
					nickName: '',
					startTime: '',
					loveType: '',
					wxid: ''
				}
			}
		},
		onShareAppMessage: function () {
		   return {
		     title: '宇青青宇全肯定',
		     path: '/pages/rili/rili'
		   }
		 },
		 onShareTimeline: function () {
		    return {
		      title: '宇青青宇全肯定'
		    }
		  },
		onShow() {
			const userInfo = uni.getStorageSync('userInfo')
			if (userInfo) {
				this.userInfo = JSON.parse(userInfo)
				// 检查演唱会管理权限
				this.canManageConcert = hasConcertPermission(this.userInfo, 'manage')
				// 检查是否超级管理员
				this.isSuperAdminFlag = isSuperAdmin(this.userInfo)
				if (this.userInfo._id) {
					this.getUserStats()
				}
			}
			// 未登录时不再自动拉起登录，需用户勾选同意后手动点击登录
		},
		methods: {
			// 切换勾选同意状态
			toggleAgree() {
				this.agreed = !this.agreed
			},
			getUserInfo() {
				// 未勾选同意隐私说明时禁止登录
				if (!this.agreed) {
					uni.showToast({
						title: '请先勾选同意《隐私说明》',
						icon: 'none'
					})
					this.agreeShake = false
					this.$nextTick(() => {
						this.agreeShake = true
						setTimeout(() => { this.agreeShake = false }, 500)
					})
					return
				}
				const _this = this
				uni.getUserProfile({
					desc: '用于完善会员资料',
					success: (result) => {
						_this.userInfo = result.userInfo
						_this.wxLogin()
					},
					fail: () => {
						
						uni.hideLoading()
						
					}
				})
			},
			wxLogin() {
				const _this = this
				uni.showLoading({ title: '加载中' })
				uni.login({
					provider: 'weixin',
					success: (res) => {
						if (res.code) {
							uniCloud.callFunction({
								name: 'user',
								data: {
									action: 'code2Session',
									js_code: res.code,
									user_info: _this.userInfo
								},
								success: (res) => {
									uni.hideLoading()
									// 检查是否被禁止登录
									if (res.result.status === -3) {
										uni.showModal({
											content: res.result.msg || '该用户已被禁止登录',
											showCancel: false
										})
										return
									}
									
									if (res.result.result && res.result.result.result && res.result.result.result._id) {
										uni.setStorageSync('userInfo', JSON.stringify(res.result.result.result))
										_this.userInfo = res.result.result.result
										_this.getUserStats()
										// 登录成功：若之前是从其他页面跳来登录的，回跳到来源页
										setTimeout(() => { backToLoginRedirect() }, 600)
									}
									
								},
								fail: (err) => {
									uni.hideLoading()
									console.log('云函数调用失败', err)
									uni.showModal({
										content: '登录失败，请重试',
										showCancel: false
									})
								}
							})
						}
					}
				})
			},
			getUserStats() {
				// 获取消费记录中的音乐节场次
				console.log('当前用户ID:', this.userInfo._id)
				
				
						
				// 获取用户详细信息（包括 startTime 和 loveType）
				uniCloud.callFunction({
					name: 'user',
					data: {
						action: 'getUser',
						open_id: this.userInfo.mp_wx_openid
					},
					success: (res) => {
						if (res.result) {
							this.profileData.joinTime = res.result.startTime || ''
							this.profileData.loveType = res.result.loveType || '宇青99'
							this.profileData.wxid = res.result.wxid || ''
							this.profileData.Province = res.result.Province || ''
							
							// 计算入坑天数
							if (res.result.startTime) {
								this.calculateJoinDays(res.result.startTime)
							}
						}
					}
				})
			},
			// 计算入坑天数
			calculateJoinDays(startTime) {
				if (!startTime) {
					this.joinDays = 0
					return
				}
				
				try {
					const startDate = new Date(startTime.replace(/-/g, '/'))
					const now = new Date()
					
					// 计算天数差
					const diffTime = now.getTime() - startDate.getTime()
					const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24))
					
					this.joinDays = diffDays >= 0 ? diffDays : 0
				} catch (e) {
					console.error('计算入坑天数失败:', e)
					this.joinDays = 0
				}
			},
			editProfile() {
				this.showEditDialog()
			},
			// 编辑单个字段
			editField(field) {
				let title = ''
				let currentValue = ''
				let placeholder = ''
				
				switch(field) {
					case 'nickName':
						title = ''
						currentValue = this.userInfo.nickName || ''
						placeholder = '请输入昵称'
						break
					case 'loveType':
						title = '你的属性'
						currentValue = this.profileData.loveType || ''
						placeholder = '请输入属性'
						break
					case 'joinTime':
						title = '入坑时间'
						currentValue = this.profileData.joinTime || ''
						placeholder = '请输入入坑时间，如：2020-01-01'
						break
					case 'Province':
						this.showProvincePopup = true
						return
				}
				
				uni.showModal({
					title: title,
					editable: true,
					placeholderText: placeholder,
					content: currentValue,
					success: (res) => {
						if (res.confirm && res.content) {
							const newValue = res.content.trim()
							if (field === 'nickName') {
								this.updateUserInfo(newValue, undefined, undefined, undefined, undefined)
							} else if (field === 'loveType') {
								this.updateUserInfo(undefined, undefined, newValue, undefined, undefined)
							} else if (field === 'joinTime') {
								this.updateUserInfo(undefined, newValue, undefined, undefined, undefined)
							}
						}
					}
				})
			},
			showEditDialog() {
				// 初始化编辑表单
				this.editForm = {
					nickName: this.userInfo.nickName || '',
					startTime: this.profileData.joinTime || '',
					loveType: this.profileData.loveType || '宇青99',
					wxid: this.profileData.wxid || ''
				}
						
				this.openEditPage()
			},
			openEditPage() {
				// 跳转到编辑页面
				uni.navigateTo({
					url: `/pages/profile/edit?nickName=${encodeURIComponent(this.editForm.nickName)}&startTime=${encodeURIComponent(this.editForm.startTime)}&loveType=${encodeURIComponent(this.editForm.loveType)}&wxid=${encodeURIComponent(this.editForm.wxid)}`
				})
			},
			// 选择省份
			selectProvince(name) {
				this.showProvincePopup = false
				this.updateUserInfo(undefined, undefined, undefined, undefined, name)
			},
			updateUserInfo(newNickName, newStartTime, newLoveType, newWxid, newProvince) {
				uni.showLoading({ title: '保存中...' })
				uniCloud.callFunction({
					name: 'user',
					data: {
						action: 'update',
						_id: this.userInfo._id,
						open_id: this.userInfo.mp_wx_openid,
						user_info: {
							nickName: newNickName || this.userInfo.nickName,
							avatarUrl: '/static/userImg/baby.jpg'
						},
						startTime: newStartTime !== undefined ? newStartTime : this.profileData.joinTime,
						loveType: newLoveType !== undefined ? newLoveType : this.profileData.loveType,
						wxid: newWxid !== undefined ? newWxid : this.profileData.wxid,
						Province: newProvince !== undefined ? newProvince : this.profileData.Province
					}
				}).then((res) => {
					uni.hideLoading()
					if (res.result) {
						// 更新本地数据
						if (newNickName) {
							this.userInfo.nickName = newNickName
						}
						if (newStartTime !== undefined) {
							this.profileData.joinTime = newStartTime
						}
						if (newLoveType !== undefined) {
							this.profileData.loveType = newLoveType
						}
						if (newWxid !== undefined) {
							this.profileData.wxid = newWxid
						}
						if (newProvince !== undefined) {
							this.profileData.Province = newProvince
						}
															
						// 更新本地存储
						const userInfo = uni.getStorageSync('userInfo')
						if (userInfo) {
							const userObj = JSON.parse(userInfo)
							if (newNickName) userObj.nickName = newNickName
							if (newStartTime !== undefined) userObj.startTime = newStartTime
							if (newLoveType !== undefined) userObj.loveType = newLoveType
							if (newWxid !== undefined) userObj.wxid = newWxid
							if (newProvince !== undefined) userObj.Province = newProvince
							uni.setStorageSync('userInfo', JSON.stringify(userObj))
						}
											
						uni.showModal({
							content: '更新成功',
							showCancel: false
						})
					}
				}).catch((err) => {
					uni.hideLoading()
					uni.showModal({
						content: `更新失败：${err.message}`,
						showCancel: false
					})
				})
			},
			// 刷新用户信息
			refreshUserInfo() {
				uni.showLoading({ title: '刷新中...' })
				
				// 调用云函数获取最新用户信息
				uniCloud.callFunction({
					name: 'user',
					data: {
						action: 'getUser',
						open_id: this.userInfo.mp_wx_openid
					}
				}).then((res) => {
					uni.hideLoading()
					if (res.result && res.result.mp_wx_openid) {
						const userData = res.result
						
						// 更新本地 userInfo
						this.userInfo = userData

						//清除本地缓存
						uni.removeStorageSync('userInfo')
						
						// 更新 profileData
						uni.setStorageSync('userInfo', JSON.stringify(userData))
								
						
						// 重新检查权限
						this.canManageConcert = hasConcertPermission(this.userInfo, 'manage')
						
						// 重新获取统计数据
						this.getUserStats()
						
						uni.showToast({
							title: '刷新成功',
							icon: 'success'
						})
					} 
				}).catch((err) => {
					uni.hideLoading()
					console.error('刷新用户信息失败:', err)
					uni.showToast({
						title: '刷新失败',
						icon: 'none'
					})
				})
			},
			goToTodo() {
				uni.navigateTo({
					url: '/pages/myTodo/myTodo'
				})
			},
			showMeetTypeDialog() {
                // 双人见面 - 跳转到现有的meet页面
							this.goToMeet()
				// uni.showActionSheet({
				// 	itemList: ['双人见面', '单人见面'],
				// 	success: (res) => {
				// 		if (res.tapIndex === 0) {
				// 			// 双人见面 - 跳转到现有的meet页面
				// 			this.goToMeet()
				// 		} else if (res.tapIndex === 1) {
				// 			// 单人见面 - 跳转到新的单人见面页面
				// 			this.goToSingleMeet()
				// 		}
				// 	}
				// })
			},
			goToMeet() {
				uni.navigateTo({
					url: '/pages/meet/meet'
				})
			},
			goToSingleMeet() {
				uni.navigateTo({
					url: '/pages/meet/singleMeet'
				})
			},
			goToPayRecord() {
				uni.navigateTo({
					url: '/pages/payRecord/record'
				})
			},
			goToConcertAdmin() {
				uni.navigateTo({
					url: '/pages/concert/admin'
				})
			},
			goToUserCancel() {
				uni.navigateTo({
					url: '/pages/profile/user-cancel'
				})
			},
			goToSuggestion() {
				uni.navigateTo({
					url: '/pages/myTodo/suggestion'
				})
			},
			goToFootprint() {
				uni.navigateTo({
					url: '/pages/footprint/footprint'
				})
			},
			
			showAbout() {
				uni.navigateTo({
					url: '/pages/profile/about'
				})
			},
			goToLunTan(){
				//复制地址
				
				uni.setClipboardData({
					data: 'http://fjywq.com',
					success: () => {
						uni.showToast({
							title: '论坛地址已复制，到浏览器查看',
							icon: 'success'
						})
					}
				})
			},
			goPrivacy() {
				uni.navigateTo({
					url: '/pages/profile/privacy'
				})
			},
		}
	}
</script>

<style lang="scss">
.page-container {
	min-height: 100vh;
	background: linear-gradient(180deg, #cff8f5 0%, #e6cffc 100%);
    padding: 1px
}

// 未登录状态
.login-box {
	min-height: 100vh;
	display: flex;
	align-items: center;
	justify-content: center;
	padding: 40rpx;
	
	.login-content {
		background: #fff;
		border-radius: 32rpx;
		padding: 80rpx 60rpx;
		text-align: center;
		box-shadow: 0 8rpx 32rpx rgba(0, 0, 0, 0.1);
		
		.login-avatar {
			font-size: 120rpx;
			margin-bottom: 32rpx;
		}
		
		.login-title {
			font-size: 40rpx;
			font-weight: bold;
			color: #333;
			margin-bottom: 16rpx;
		}
		
		.login-desc {
			font-size: 28rpx;
			color: #999;
			margin-bottom: 48rpx;
		}
		
		// 勾选同意行
		.agree-row {
			display: flex;
			align-items: flex-start;
			text-align: left;
			margin-bottom: 40rpx;
			padding: 8rpx 4rpx;
			
			&--shake {
				animation: agree-shake 0.4s ease;
			}
			
			.agree-checkbox {
				flex-shrink: 0;
				width: 36rpx;
				height: 36rpx;
				border: 3rpx solid #c9b8e8;
				border-radius: 50%;
				margin-right: 16rpx;
				margin-top: 2rpx;
				display: flex;
				align-items: center;
				justify-content: center;
				background: #fff;
				transition: all 0.2s;
				
				&--checked {
					border-color: #c62828;
					background: linear-gradient(135deg, #c62828 0%, #d32f2f 100%);
				}
				
				.agree-check-icon {
					color: #fff;
					font-size: 24rpx;
					line-height: 1;
				}
			}
			
			.agree-text {
				flex: 1;
				font-size: 24rpx;
				color: #999;
				line-height: 1.6;
				
				.agree-link {
					color: #8b5cf6;
				}
			}
		}
		
		.login-btn {
			width: 100%;
			height: 88rpx;
			background: linear-gradient(135deg, #c62828 0%, #d32f2f 100%);
			color: #fff;
			border-radius: 44rpx;
			font-size: 32rpx;
			border: none;
			transition: opacity 0.2s;
			
			&--disabled {
				opacity: 0.45;
			}
		}
	}
}

// 已登录状态
.profile-box {
	padding: 0 30rpx 40rpx;
}

// 用户信息卡片
.user-card {
	background: linear-gradient(135deg, #d49ff8 0%, #a9fafa 100%);
	border-radius: 24rpx;
	padding: 40rpx;
	margin: 20rpx 0;
	display: flex;
	align-items: center;
	box-shadow: 0 8rpx 24rpx rgba(198, 40, 40, 0.3);
	
	.user-avatar {
		width: 120rpx;
		height: 120rpx;
		border-radius: 50%;
		background: rgba(255, 255, 255, 0.2);
		margin-right: 32rpx;
		border: 4rpx solid rgba(255, 255, 255, 0.5);
	}
	
	.user-info {
		flex: 1;
		display: flex;
		align-items: center;
		justify-content: space-between;
        .user-name{
			color: #fff;
			
			.archive-value {
				font-size: 28rpx;
				color: #fff;
				margin-top: 8rpx;
				cursor: pointer;
				transition: opacity 0.3s;
				
				&:active {
					opacity: 0.7;
				}
			}
        }
		
		.user-nick-name {
			font-size: 40rpx;
			font-weight: bold;
			cursor: pointer;
			transition: opacity 0.3s;
			
			&:active {
				opacity: 0.7;
			}
		}
		
		.user-edit-btn {
			background: rgba(255, 255, 255, 0.2);
			color: #fddb40;
			padding: 16rpx 32rpx;
			border-radius: 32rpx;
			font-size: 28rpx;
		}
	}
}

// 档案卡片
.archive-box {
	background: #fff;
	border-radius: 24rpx;
	padding: 32rpx;
	margin: 20rpx 0;
	box-shadow: 0 4rpx 16rpx rgba(0, 0, 0, 0.08);
	
	.archive-title {
		display: flex;
		align-items: center;
		margin-bottom: 24rpx;
		font-size: 32rpx;
		font-weight: bold;
		color: #333;
		
		.archive-title-bar {
			width: 6rpx;
			height: 32rpx;
			background: #c62828;
			border-radius: 3rpx;
			margin-right: 12rpx;
		}
	}
	
	.archive-content {
		.archive-item {
			background: #fff8e1;
			border-radius: 16rpx;
			padding: 24rpx;
			margin-bottom: 16rpx;
			
			&.full-width {
				margin-bottom: 0;
			}
			
			.archive-label {
				font-size: 24rpx;
				color: #666;
				margin-bottom: 12rpx;
				
				.archive-tip {
					color: #999;
					font-size: 22rpx;
				}
			}
			
			.archive-value {
				font-size: 28rpx;
				color: #333;
				font-weight: 500;
				
				&.highlight {
					font-size: 48rpx;
					font-weight: bold;
					color: #c62828;
				}
			}
		}
	}
}

// 功能菜单
.menu-box {
	background: #fff;
	border-radius: 24rpx;
	overflow: hidden;
	margin: 20rpx 0;
	box-shadow: 0 4rpx 16rpx rgba(0, 0, 0, 0.08);
	
	.menu-item {
		display: flex;
		align-items: center;
		padding: 32rpx;
		border-bottom: 1rpx solid #f0f0f0;
		
		&:last-child {
			border-bottom: none;
		}
		
		&:active {
			background: #f5f5f5;
		}
		
		.menu-icon {
			font-size: 40rpx;
			margin-right: 24rpx;
		}
		
		.menu-text {
			flex: 1;
			font-size: 30rpx;
			color: #333;
		}
		
		.menu-arrow {
			font-size: 28rpx;
			color: #999;
		}
	}
}

// 其他信息
.info-box {
	background: #fff;
	border-radius: 24rpx;
	overflow: hidden;
	margin: 20rpx 0;
	box-shadow: 0 4rpx 16rpx rgba(0, 0, 0, 0.08);
	
	.info-item {
		display: flex;
		align-items: center;
		padding: 32rpx;
		border-bottom: 1rpx solid #f0f0f0;
		
		&:last-child {
			border-bottom: none;
		}
		
		&:active {
			background: #f5f5f5;
		}
		
		.info-icon {
			font-size: 40rpx;
			margin-right: 24rpx;
		}
		
		.info-text {
			flex: 1;
			font-size: 28rpx;
			color: #666;
		}
		
		.info-text-danger {
			color: #ef4444;
		}
		
		.info-arrow {
			font-size: 28rpx;
			color: #999;
		}
	}
}

.version {
	text-align: center;
	font-size: 24rpx;
	color: #999;
	padding: 40rpx 0;
}

/* 省份选择弹窗 */
.province-mask {
	position: fixed;
	top: 0;
	left: 0;
	right: 0;
	bottom: 0;
	background: rgba(0, 0, 0, 0.5);
	z-index: 998;
}

.province-popup {
	position: fixed;
	top: 50%;
	left: 50%;
	transform: translate(-50%, -50%);
	width: 600rpx;
	max-height: 800rpx;
	background: #fff;
	border-radius: 24rpx;
	z-index: 999;
	overflow: hidden;
	display: flex;
	flex-direction: column;
}

.province-popup-title {
	text-align: center;
	font-size: 32rpx;
	font-weight: bold;
	padding: 30rpx 0;
	border-bottom: 1rpx solid #eee;
	color: #333;
}

.province-scroll {
	max-height: 700rpx;
}

.province-option {
	padding: 24rpx 40rpx;
	font-size: 30rpx;
	color: #333;
	text-align: center;
	border-bottom: 1rpx solid #f5f5f5;
}

.province-option:active {
	background: #f0f0f0;
}

@keyframes agree-shake {
	0%, 100% { transform: translateX(0); }
	20% { transform: translateX(-12rpx); }
	40% { transform: translateX(12rpx); }
	60% { transform: translateX(-8rpx); }
	80% { transform: translateX(8rpx); }
}
</style>
