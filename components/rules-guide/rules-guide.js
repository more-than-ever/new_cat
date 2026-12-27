Component({
  properties: {
    night: Boolean,
    fontScale: {type:Number, value:1},
    inRoom: Boolean,
    mapKey: Array,
    hidingSeconds: {type:Number, value:60},
    chaseMinutes: {type:Number, value:6},
    target: {type:Number, value:0},
    catVision: {type:Number, value:300},
    mouseVision: {type:Number, value:200}
  },
  data: {section:'',example:require('../../utils/board-pieces').guideKey},
  methods: {
    closeGuide() { this.triggerEvent('close'); },
    toggleSection(event) {
      const key=event.currentTarget.dataset.section;
      const section=key==='start'?'':key;
      if (['', 'vision', 'supply', 'safety'].includes(section) && section !== this.data.section) {
        this.setData({section});
      }
    }
  }
});
