  // This answers only the readiness question. Delivery can be confirmed
  // only by the recipient of the text. An idle document proves nothing.
  if(/^claudeBridgeChat(\.|$)/.test(V))window.__kaminTakes=function(n){
    var answer={};
    window.dispatchEvent(new CustomEvent('kamin-find-writer',{detail:answer}));
    if(typeof answer.line!=='boolean')return;
    fetch('/__ipc',{method:'POST',body:JSON.stringify({__kaminTakes:n,line:answer.line,__view:V,document:d})}).catch(function(){});
  };
  if(V.indexOf('claudeBridgeChat.')===0)window.__kaminStands=function(){
    fetch('/__ipc',{method:'POST',body:JSON.stringify({__kaminStands:true,__view:V,document:d})}).catch(function(){});
  };
