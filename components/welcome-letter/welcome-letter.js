const welcome=require('../../utils/welcome');
const HOLD_MS=4800, PACK_MS=500;
Component({
  properties:{
    enabled:{type:Boolean,value:false,observer(value){
      if (!this.readyForMail) return;
      if(value) this.schedule();
      else this.reset();
    }}
  },
  data:{shown:false,packing:false,replay:false},
  lifetimes:{
    ready(){
      this.readyForMail=true;
      this.stopWatch=welcome.watch(()=>this.schedule());
      this.schedule();
    },
    detached(){
      this.readyForMail=false;
      this.stopWatch?.();
      this.clearTimers();
    }
  },
  pageLifetimes:{
    show(){this.hiddenPage=false;this.schedule();},
    hide(){this.hiddenPage=true;this.reset();}
  },
  methods:{
    clearTimers(){
      clearTimeout(this.arrival);
      clearTimeout(this.pack);
      clearTimeout(this.finish);
    },
    reset(){
      this.clearTimers();
      if(this.data.shown) this.setData({shown:false,packing:false,replay:false});
    },
    schedule(){
      if(!this.readyForMail || !this.data.enabled || this.hiddenPage || this.data.shown) return;
      clearTimeout(this.arrival);
      // Give navigation, consent and other foreground sheets priority.
      this.arrival=setTimeout(()=>{
        if(this.data.enabled && !this.hiddenPage && this.readyForMail && welcome.take()) this.play();
      },360);
    },
    play(replay=false){
      if(!this.readyForMail || !this.data.enabled || this.hiddenPage || this.data.shown) return;
      this.clearTimers();
      this.setData({shown:true,packing:false,replay:replay===true});
      this.pack=setTimeout(()=>this.collect(),HOLD_MS);
    },
    collect(){
      if(!this.data.shown || this.data.packing) return;
      clearTimeout(this.pack);
      this.setData({packing:true});
      this.finish=setTimeout(()=>this.reset(),PACK_MS);
    },
    noop(){}
  }
});
