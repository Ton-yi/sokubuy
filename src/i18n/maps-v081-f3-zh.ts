/** Wave F3 (v0.8.1) Simplified Chinese copy: map decision plain-copy, empty states, and cross-step prompt. */
export const mapsV081F3Zh = {
  plainScopeEventDesc: '这场活动的地图：这里的改动只影响本场活动，不会改写团队地图库。',
  plainScopeLibraryDesc: '团队地图库：供以后多场活动反复使用；套用到本活动后会生成独立副本。',
  plainSaveModeOverwriteDesc: '直接更新原团队模板，下次新活动选用它时自动带上最新改动。',
  plainSaveModeCreateDesc: '保留原团队模板不动，另建一张新模板存入团队地图库。',
  plainBoothFormatHeading: '摊位号怎么写',
  plainBoothFormatAutoMatchNote: '导入任务时两种写法都会自动识别，这里只决定地图上显示的样式。',
  emptyHallTemplateValue: '先准备一张展厅底图或模板，才能在现场地图上点选摊位并规划路线。',
  emptyActivityMapValue: '把展厅地图套用到这场活动后，跑摊成员就能在手机地图上逐摊打卡。',
  emptyActivityMapPrimaryMarket: '去模板市场选一张',
  emptyActivityMapAltMarket: '或去模板市场找找',
  emptyActivityMapAltCreate: '上传底图或空白手绘',
  crossStepApplyPrompt: '已加入 {target}，要立即套用到本活动吗？',
  crossStepApplyBtn: '立即套用',
  crossStepLaterBtn: '稍后',
} as const;
