  // The program holds keys for this chat. It is told when the caret stands in a
  // line that takes them; line:false, when a button or a dialog has the keyboard.
  if(/^claudeBridgeChat(\.|$)/.test(V))window.__kaminTakes=function(n,tab){
    if(V==='claudeBridgeChat'){
      // A delayed caret check cannot grant a different tab the previous keys.
      if(!tab)return;
      if(!window.__kaminDisplayed||window.__kaminDisplayed()!==tab){
        fetch('/__ipc',{method:'POST',body:JSON.stringify({__kaminTakes:n,line:false,__view:V,document:d})}).catch(function(){});
        return;
      }
    }
    var p=document.getElementById('prompt-input'),D=document;
    var free=function(){var a=D.activeElement;return !a||a===D.body||!!a.closest('[inert]')};
    if(!p&&!D.querySelector('input,textarea'))return;
    if(p&&free()&&!D.querySelector('[aria-modal="true"]')){
      if(p.closest('[inert]'))p=D.querySelector('.xterm-helper-textarea');
      if(p)p.focus({preventScroll:true});
    }
    var a=D.activeElement,line=!free()&&(a.tagName==='TEXTAREA'||a.isContentEditable||
      a.tagName==='INPUT'&&!/^(button|submit|reset|checkbox|radio|range|color|file|image)$/.test(a.type));
    fetch('/__ipc',{method:'POST',body:JSON.stringify({__kaminTakes:n,line:line,__view:V,document:d})}).catch(function(){});
  };
  // Whether it has what it was given: said once nothing pressed is waiting here.
  if(/^claudeBridgeChat(\.|$)/.test(V))window.__kaminHas=function(n){
    requestIdleCallback(function(){
      fetch('/__ipc',{method:'POST',body:JSON.stringify({__kaminTakes:n,line:true,__view:V,document:d})}).catch(function(){});
    },{timeout:300});
  };
  if(V.indexOf('claudeBridgeChat.')===0)window.__kaminStands=function(){
    fetch('/__ipc',{method:'POST',body:JSON.stringify({__kaminStands:true,__view:V,document:d})}).catch(function(){});
  };
