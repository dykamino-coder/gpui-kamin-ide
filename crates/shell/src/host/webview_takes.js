  // The page is asked whether its caret stands where the person writes in this
  // chat, and is given the text that has waited for it. It says what it has
  // done with every part, once however often it is told: only who has put the
  // text there can say so. No answer: the chat is not ready, ask again.
  if(/^claudeBridge(Chat(\.|$)|ConsoleView$)/.test(V)){
    var said={},say=function(what){
      what.__view=V;what.document=d;
      fetch('/__ipc',{method:'POST',body:JSON.stringify(what)}).catch(function(){});
    },page=function(name,detail){
      window.dispatchEvent(new CustomEvent(name,{detail:detail}));
      return detail;
    };
    window.__kaminTakes=function(n,tab){
      if(V==='claudeBridgeChat'&&(!tab||window.__kaminDisplayed?.()!==tab)){
        say({__kaminTakes:n,line:false});
        return;
      }
      var line=page('kamin-find-writer',{}).line;
      if(typeof line==='boolean')say({__kaminTakes:n,line:line});
    };
    // The answer may be another one now: ask again at once.
    window.__kaminLine=function(){say({__kaminLine:true});};
    window.__kaminPut=function(n,chat,text){
      if(!(n in said)){
        var has=page('kamin-put-text',{chat:chat,text:text}).has;
        if(typeof has!=='boolean')return;
        said[n]=has;
      }
      say({__kaminTook:n,has:said[n]});
    };
  }
  if(V.indexOf('claudeBridgeChat.')===0)window.__kaminStands=function(){
    fetch('/__ipc',{method:'POST',body:JSON.stringify({__kaminStands:true,__view:V,document:d})}).catch(function(){});
  };
