// The standalone reader can fold sections. Consent and rules always show the full copy.
const topics = [
  {
    id:'location', icon:'pin', title:'谁能看到我的位置？',
    brief:'手机按本队视野查看。获授权的电脑可看全场位置与轨迹，详情见「展开全部」。',
    paragraphs:[
      '选场地、准备和追逐时会用到定位。对手按本场视野规则看到你。',
      '参赛房主的手机按本队视野显示，获授权的电脑工作台可看全场位置和轨迹。',
      '获授权的运营人员可查看各场活动的位置，房主和场外裁判可在获得相应权限后查看本场全员的位置。开启出局观战的场次，被抓成员也可查看全场。'
    ]
  },
  {
    id:'profile', icon:'user', title:'头像和昵称',
    paragraphs:[
      '可选择微信昵称和头像，也可以自填称呼。昵称会在活动中展示，避免填写联系方式。选取的头像只保存在本机。'
    ]
  },
  {
    id:'tracks', icon:'route', title:'轨迹保留多久？',
    paragraphs:[
      '场内轨迹保留 7 天。赛后，本机可缓存本人轨迹，最晚随本场轨迹到期失效。可在「我的战绩」清除。你可导出本人轨迹，房主或场外裁判可联网导出全员轨迹。'
    ]
  },
  {
    id:'permissions', icon:'settings', title:'怎样管理权限？',
    paragraphs:[
      '后台定位需要单独授权，可在微信设置管理。粘贴房间码、同步微信步数、保存海报由你主动操作。'
    ]
  },
  {
    id:'outdoor', icon:'warning', title:'户外安全与紧急暂停',
    paragraphs:[
      '留在活动边界内，避开车道、水边、台阶和封闭区域。先停稳再看手机或扫码。遇险先到安全处。',
      '参赛时点地图右侧「暂停」并确认，可请求暂停全场。组织者可以恢复。普通成员也可在「战况 → 设置」点「SOS 联系主持人」单独求助。'
    ]
  },
  {
    id:'share', icon:'share', title:'分享后能看到什么？',
    paragraphs:[
      '开局前，收到邀请的人可以直接入房。开局后新玩家须经房主批准。持有邀请卡片的人可看分享者一方至少延迟 30 秒的位置，不显示名字。卡片可被转发，请只发给信任的人。个人战报含昵称、阵营和成绩，不含轨迹。'
    ]
  },
  {
    id:'rooms', icon:'door', title:'房间和订单',
    paragraphs:[
      '连续 2 小时无人使用，房间会自动清理。如仍有付费时长或待处理房间订单，会保留房号、房主标识、场地规则和额度，清空其他成员和临时位置。主动删房后，本房剩余时长失效，个人未用行迹点保留。'
    ]
  },
  {
    id:'gift', icon:'image', title:'赠送的房间卡怎么用？',
    paragraphs:[
      '每个微信账号赠 3 张，同一账号跨设备共享。我们按账号记录赠送、剩余数量和使用记录。公测期间免费开房，房间卡留到正式计费后使用。仅房主主动确认才扣卡，不能转赠或提现。'
    ]
  },
  {
    id:'balance', icon:'bag', title:'行迹点充值与使用',
    paragraphs:[
      '微信处理充值与个人行迹点余额，同一账号可跨房间使用。充值不会自动消费。房主确认开通、升档或续时后才扣点，兑换的权益只在该房间生效。',
      '查余额及扣点时，我们向微信提供微信用户标识和请求 IP 地址，用于核验账户和交易，并向微信查询余额。我们记录微信用户标识、订单号、充值金额、点数、相关房间标识和交易状态，用于核对充值与扣点、开通权益和处理售后。删房后仍保留订单记录。'
    ]
  }
];

const inlineTopics=[...topics.filter(t=>t.id==='outdoor'),...topics.filter(t=>t.id!=='outdoor')];
Component({
  properties: {night:Boolean, journal:Boolean, artwork:Object, contractName:{type:String,value:'微信隐私保护指引'}},
  data: {topics, inlineTopics, expanded:{location:true}, extended:false},
  methods: {
    toggleTopic(event) {
      const {id}=event.currentTarget.dataset;
      if (!topics.some(t=>t.id===id)) return;
      const expanded={...this.data.expanded, [id]:!this.data.expanded[id]};
      this.setData({expanded});
    },
    toggleAll() {
      const extended=!this.data.extended;
      const expanded={};
      if (extended) for (const topic of topics) expanded[topic.id]=true;
      this.setData({extended, expanded});
    },
    openContract() {
      const unavailable = () => wx.showToast({title:'暂时无法打开微信隐私指引，请稍后重试', icon:'none'});
      if (typeof wx.openPrivacyContract !== 'function') return unavailable();
      wx.openPrivacyContract({fail:unavailable});
    }
  }
});
