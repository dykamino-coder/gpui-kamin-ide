<script>// Транспорт документа: ограниченные очереди, порядок POST и ACK после dispatch.
(function () {
  var s=window.__kaminInitialState,n=0,d=window.__kaminDocument,V=__VIEW__;
  var target=window.__kaminTarget,serial=0,out=[],outBytes=0,sending=false,failed=false,failedReason='';
  // Give the page the first chance to handle Escape, including a nested menu.
  if(target && target.modal)window.addEventListener('keydown',function(e){
    if(e.key!=='Escape'||e.repeat)return;
    setTimeout(function(){
      fetch('/__ipc',{method:'POST',body:JSON.stringify({__view:V,__kaminEscape:e.defaultPrevented,
        owner:target.owner,document:target.document})}).catch(function(){});
    },0);
  },true);
  // Includes base64 attachments and their envelope; native uses the same ceiling.
  var LIMIT=33554432,COUNT=512,BYTES=67108864;
  function size(v){return new TextEncoder().encode(v).length}
  // Visible transport state. A late delivery shows a banner that clears when the
  // FIFO moves again; a terminal failure keeps it with a Reload: the new document
  // re-reads its state from the host, which owns it.
  function banner(text,reload){
    window.__kaminTransportBanner=text;
    try{
      var el=document.getElementById('__kamin-transport-banner');
      if(!text){if(el)el.remove();return}
      if(!el){el=document.createElement('div');el.id='__kamin-transport-banner';el.setAttribute('role','alert');
        el.style.cssText='position:fixed;left:0;right:0;top:0;z-index:2147483647;padding:6px 10px;font:12px sans-serif;background:#5a1d1d;color:#fff;display:flex;gap:8px;align-items:center';
        document.body.appendChild(el)}
      el.textContent=text;
      if(reload){var b=document.createElement('button');b.textContent='Reload';b.onclick=function(){leaving();location.reload()};el.appendChild(b)}
    }catch(e){/* no DOM yet: the flag above still reports it */}
  }
  // The page keeps what the host does not have yet, to its last key: it outlives the page.
  function leaving(){try{if(window.__kaminLeaving)window.__kaminLeaving()}catch(e){console.error('KaminIDE unsaved text',e)}} window.addEventListener('pagehide',leaving);
  // The shell has turned this document away: whatever it sends is lost, and it
  // looks alive on the screen. It loads itself again as soon as the shell has a
  // page for the view; a page that is turned away again and again stops there.
  function cancelled(){
    if(failed)return;
    failed=true;failedReason='document cancelled';out=[];outBytes=0;q=[];qBytes=0;
    if(retry){clearTimeout(retry);retry=null}
    console.warn('KaminIDE document cancelled, loading again',V,d);
    leaving();
    var key='kamin-loaded-again',now=Date.now(),times=[],began=now;
    try{times=JSON.parse(sessionStorage.getItem(key)||'[]').filter(function(t){return now-t<30000})}catch(e){/* none */}
    if(times.length>=4){banner('Chat view disconnected (document cancelled)',true);return}
    function again(){
      if(sealed!==null){setTimeout(again,250);return}
      fetch(location.href).then(function(r){return r.ok?r.text():''},function(){return ''}).then(function(html){
        if(sealed!==null||html.indexOf('window.__kaminTarget=')<0){
          if(Date.now()-began>10000)banner('Chat view disconnected (document cancelled)',true);
          setTimeout(again,500);return;
        }
        try{sessionStorage.setItem(key,JSON.stringify(times.concat(now)))}catch(e){/* only a limit */}
        try{var a=document.activeElement;if(a&&a.tagName==='TEXTAREA')sessionStorage.setItem('kamin-typing','1')}catch(e){/* keys of a moment */}
        leaving();location.reload();
      });
    }
    setTimeout(again,200); // a page that is being replaced is gone before this
  }
  // Nothing says why a request of the page failed; the shell is asked.
  function alive(resumed){
    fetch('/__ipc',{method:'POST',body:JSON.stringify({__kaminAlive:true,__kaminResumed:resumed,__view:V,document:d})})
      .then(function(r){return r.text()}).then(function(status){if(status==='cancelled')cancelled()}).catch(function(){});
  }
  // The person was typing when the page loaded itself again: the keys of the
  // moment without an input go into it as soon as it has the focus.
  (function(){
    try{if(!sessionStorage.getItem('kamin-typing'))return;sessionStorage.removeItem('kamin-typing')}catch(e){return}
    var keys='',end=function(){window.removeEventListener('keydown',key,true);document.removeEventListener('focusin',focus,true)};
    function typing(el){return el&&el.tagName==='TEXTAREA'}
    function key(e){
      if(typing(document.activeElement)||e.ctrlKey||e.metaKey||(e.altKey&&!e.getModifierState('AltGraph')))return;
      if(e.key.length===1)keys+=e.key;else if(e.key==='Backspace')keys=keys.slice(0,-1);else if(e.key==='Escape')window.__kaminEscaped=true;else return;
      e.preventDefault();
    }
    function focus(e){
      if(!typing(e.target))return;
      end();if(keys)setTimeout(function(){document.execCommand('insertText',false,keys)},0);
    }
    window.addEventListener('keydown',key,true);document.addEventListener('focusin',focus,true);setTimeout(end,5000);
  })();
  // Shown again: a page cut off meanwhile comes back before anyone types into it.
  document.addEventListener('visibilitychange',function(){if(!document.hidden&&!failed)alive()});
  function fail(item,reason){
    if(failed)return;
    failed=true;failedReason=reason;out=[];outBytes=0;q=[];qBytes=0;
    clearTimeout(item.deadline);
    console.error('KaminIDE transport failed',V,item.sequence,reason);
    banner('Chat view disconnected ('+reason+')',true);
    // Out of band: this notice cannot wait behind the failed FIFO. Native retains it on reconnect.
    var notice=JSON.stringify({__kaminTransportFailed:true,__view:V,document:d,
      transportSequence:item.sequence,targetDocument:target&&target.document,reason:reason});
    var attempts=0;
    function report(){
      var controller=new AbortController(),timer=setTimeout(function(){controller.abort()},2000);
      fetch('/__ipc',{method:'POST',signal:controller.signal,body:notice})
        .then(function(r){return r.text()}).then(function(status){
          if(status!=='ok')throw new Error(status);
        }).catch(function(e){
          if(++attempts<8)setTimeout(report,250);
          else console.error('KaminIDE failure notice unavailable after bounded retries',e);
        }).finally(function(){clearTimeout(timer)});
    }
    report();
  }
  window.__kaminReverseComplete=function(document,sequence,result){
    if(document!==d)return;
    // Every item was answered `ok` (durable) before; the host later refused one:
    // this document's FIFO is no longer what the host has, so it ends visibly.
    if(result==='cancelled')cancelled();
    else if(result==='rejected')fail({sequence:sequence,deadline:null},'delivery refused');
  };

  function send(){
    if(failed||sending||!out.length)return;
    sending=true;
    var item=out[0],finished=false,controller=new AbortController();
    // `ok` means the shell has the frames on disk. One request carries every
    // frame queued while the previous one was being written (one disk write for
    // a burst of keys), all or none. A hung or failed POST is transient: the
    // shell skips frames it already has, so the same request is retried, and a
    // banner says so while it lasts.
    var head='{"__view":'+JSON.stringify(V)+',"document":'+JSON.stringify(d)+',"__kaminFrames":[',
      count=1,total=size(head)+2+item.bytes;
    while(count<out.length&&total+out[count].bytes+1<=LIMIT){total+=out[count].bytes+1;count++}
    if(!item.deadline)item.deadline=setTimeout(function(){
      console.error('KaminIDE transport delayed',V,item.sequence,'delivery deadline');
      banner('Chat view is not reaching KaminADE (delivery deadline); retrying',false);
    },20000);
    var timer=setTimeout(function(){complete('timeout');controller.abort()},2000),request;
    function complete(status){
      if(finished||failed||out[0]!==item)return;finished=true;clearTimeout(timer);sending=false;
      if(status==='ok'){
        if(window.__kaminTransportBanner)banner(null);
        clearTimeout(item.deadline);
        out.splice(0,count).forEach(function(sent){outBytes-=sent.bytes});send();return;
      }
      if(status==='cancelled'){clearTimeout(item.deadline);cancelled();return}
      // busy: shared capacity is full; it is not this document's fault budget.
      // Only an explicit refusal is terminal.
      if(status==='rejected'&&++item.attempts>=8){fail(item,'delivery refused');return}
      setTimeout(send,250);
    }
    var body=count===1?item.body:head+out.slice(0,count).map(function(sent){return sent.body}).join(',')+']}';
    try{request=fetch('/__ipc',{method:'POST',body:body,signal:controller.signal})}catch(error){request=Promise.reject(error)}
    Promise.resolve(request)
      .then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);return r.text()})
      .then(complete,function(){complete('error')});
  }
  function P(o){
    if(failed)throw new Error('KaminIDE transport failed for this document: '+failedReason);
    o.__view=V;o.document=d;o.transportSequence=serial+1;
    var body=JSON.stringify(o),bytes=size(body);
    if(bytes>LIMIT||out.length>=COUNT||outBytes+bytes>BYTES){
      throw new RangeError('KaminIDE postMessage: message or queue capacity exceeded');
    }
    ++serial;out.push({body:body,bytes:bytes,sequence:serial,attempts:0,deadline:null});outBytes+=bytes;send();return true;
  }
  var pending=null,busy=false,retry=null,sealed=null,stateJson=JSON.stringify(s);
  // Seal on the renderer thread before native may replace the document. This bypasses
  // an outstanding state POST; its higher sequence makes that older POST harmless.
  // Windows can cancel shutdown. Publish the current state without sealing
  // the document or disturbing the ordinary state POST and its retries.
  window.__kaminCheckpoint=function(checkpoint){
    if(sealed!==null)return;
    leaving();
    var body=JSON.stringify({checkpoint:checkpoint,document:d,sequence:++n,state:stateJson===undefined?undefined:JSON.parse(stateJson)});
    fetch('/__handoff',{method:'POST',body:body}).catch(function(e){console.error('KaminIDE checkpoint failed',e)});
  };
  window.__kaminHandoff=function(token,evict){
    // A cache eviction can wait. Leave the page live if its last edit or
    // reading place cannot be put away. A silent handoff retains the renderer.
    if(evict && sealed===null && window.__kaminCanSuspend){
      leaving();
      if(!window.__kaminCanSuspend())return;
    }
    // A lost final POST is asked for again: the same sealed snapshot, never another.
    if(sealed!==null&&sealed!==token)return;
    if(sealed===null){sealed=token;++n;if(!evict||!window.__kaminCanSuspend)leaving()}
    if(retry){clearTimeout(retry);retry=null}
    var body=JSON.stringify({token:token,document:d,sequence:n,state:stateJson===undefined?undefined:JSON.parse(stateJson)});
    fetch('/__handoff',{method:'POST',body:body}).catch(function(e){console.error('KaminIDE state handoff failed',e)});
  };
  window.__kaminCancelHandoff=function(token){
    if(sealed!==token)return;sealed=null;
    pending=JSON.stringify({__view:V,__kaminState:true,document:d,sequence:++n,state:stateJson===undefined?undefined:JSON.parse(stateJson)});S();
  };
  function S(){
    if(sealed!==null||busy||!pending)return;
    var o=pending;pending=null;busy=true;
    Promise.resolve().then(function(){return fetch('/__ipc',{method:'POST',body:o})})
      .then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);return r.text()})
      .then(function(t){if(t==='cancelled')alive();if(t!=='ok')throw new Error('snapshot rejected')})
      .then(function(){busy=false;S()},function(e){
        busy=false;if(sealed!==null||failed)return;
        console.warn('KaminIDE setState: retrying snapshot',e);
        if(pending){S()}else{
          pending=JSON.stringify({__view:V,__kaminState:true,document:d,sequence:++n,state:stateJson===undefined?undefined:JSON.parse(stateJson)});
          retry=setTimeout(function(){retry=null;S()},500);
        }
      });
  }
  var api={postMessage:function(m){P({__kaminWebview:true,msg:m})},
    getState:function(){return s},setState:function(v){
      if(sealed!==null)throw new Error('KaminIDE document is handing off its final state');
      var j=JSON.stringify(v);
      if(j!==undefined&&size(j)>__STATE_LIMIT__){throw new RangeError('KaminIDE setState: snapshot exceeds __STATE_LIMIT__ UTF-8 bytes')}
      pending=JSON.stringify({__view:V,__kaminState:true,document:d,sequence:++n,state:j===undefined?undefined:JSON.parse(j)});
      s=v;stateJson=j;if(retry){clearTimeout(retry);retry=null}S();return v;
    }};
  window.acquireVsCodeApi=function(){return api};
  // Many chats stand on one canvas: they open together, and one with nothing to
  // scroll gives the wheel back.
  // How high the part for writing is: a note of the program keeps clear of it.
  window.__kaminFoot=function(px){
    fetch('/__ipc',{method:'POST',body:JSON.stringify({__kaminFoot:px,__view:V,document:d})}).catch(function(){});
  };
  /*__TAKES__*/
  if(V.indexOf('claudeBridgeChat.')===0)window.__kaminShowConsoles=function(){
    fetch('/__ipc',{method:'POST',body:JSON.stringify({__kaminShowConsoles:true,__view:V,document:d})}).catch(function(){});
  };
  if(V.indexOf('claudeBridgeChat.')===0)window.addEventListener('wheel',function(e){
    if(e.defaultPrevented||e.ctrlKey||!e.deltaY)return;
    for(var t=e.target;t&&t.nodeType===1;t=t.parentElement){
      if(t.scrollHeight>t.clientHeight&&/auto|scroll/.test(getComputedStyle(t).overflowY))return;
    }
    fetch('/__ipc',{method:'POST',body:JSON.stringify({__kaminWheel:e.deltaY,__view:V,document:d})}).catch(function(){});
  },{passive:true});
  // Only a switch delivered to this document can lift the window's cover.
  // The extension matched the shell session to its (different) Bridge tab.
  var selected=null;
  if(V==='claudeBridgeChat')window.__kaminShown=function(tab,seq,generation,rows){
    if(!selected||failed||sealed!==null||!target)return;
    if(tab!==selected[0]||seq!==selected[1]||generation!==selected[2])return;
    var choice=selected[3];selected=null;
    window.__kaminPainted(choice.session,choice.choice,tab,rows);
  };
  if(V==='claudeBridgeChat')window.__kaminPainted=function(session,number,tab,rows){
    if(!session||!number||failed||sealed!==null||!target)return;
    var choice={session:session,choice:number,tab:tab,rows:rows===true||undefined};
    fetch('/__ipc',{method:'POST',body:JSON.stringify({__view:V,document:d,
      __kaminShown:choice,owner:target.owner,page:target.document})}).catch(function(){});
  };
  var q=[],qBytes=0,ready=document.readyState!=='loading';
  // ACKs have their own lane: they never wait behind this page's frames, and one
  // request carries every ACK gathered while the previous one was in flight.
  // A lost ACK batch is not retried: the host's deadline for those posts decides.
  var acks=[],acking=false,delivered=0;
  function ack(e,accepted){
    acks.push({owner:e.owner,document:e.document,sequence:e.sequence,accepted:accepted});
    flushAcks();
  }
  function flushAcks(){
    if(acking||!acks.length)return;
    acking=true;var batch=acks;acks=[];
    fetch('/__ipc',{method:'POST',body:JSON.stringify({__kaminAcks:batch,__view:V,document:d})})
      .then(function(r){return r.text()}).then(function(status){
        if(status!=='ok')console.warn('KaminIDE ACK batch',status,batch.length);
      },function(e){console.warn('KaminIDE ACK batch failed',batch.length,e)})
      .then(function(){acking=false;flushAcks()});
  }
  // The host has given the page all it missed while hidden. What the page had to
  // ask for after that (`__kaminAwaits`: a promise, or nothing) comes later still.
  // The second frame from then on follows the one with all of it: only then is the
  // picture a new one.
  function current(mark){
    var asked;
    try{asked=window.__kaminAwaits&&window.__kaminAwaits()}catch(e){console.warn('KaminIDE catch-up',e)}
    function drawn(){requestAnimationFrame(function(){requestAnimationFrame(function(){
      fetch('/__ipc',{method:'POST',body:JSON.stringify({__kaminCurrent:mark,__view:V,document:d})}).catch(function(){});
    })})}
    if(asked&&asked.then)asked.then(drawn,drawn);else drawn();
  }
  function matches(e){return target&&e.owner===target.owner&&e.document===target.document}
  function D(e){
    // Once reverse delivery has failed, reject BEFORE any extension listener can run.
    // An action dispatched before failure may have an uncertain ACK; it is never replayed here.
    if(failed)return;
    // Only the shell places this envelope on the ordered pull lane. Keep
    // the renderer epoch and outgoing serial. Only host posts start at one.
    if(e.resumeChat===true){
      if(target&&e.owner===target.owner&&e.document!==target.document){
        target=window.__kaminTarget={owner:e.owner,document:e.document};delivered=0;
        selected=null;window.dispatchEvent(new Event('kamin-host-replaced'));
      }
      if(matches(e))alive(e.document);
      return;
    }
    if(!matches(e)){ack(e,false);return}
    // An envelope is dispatched at most once per document; a repeat is only
    // confirmed. The host numbers its posts increasingly for a document's life.
    if(e.sequence<=delivered){ack(e,true);return}
    delivered=e.sequence;
    if(V==='claudeBridgeChat'&&e.msg&&e.msg.channel==='tab:switched'){
      var args=e.msg.args;
      selected=args&&args[3]&&args[3].session?args:null;
    }
    if(e.msg&&typeof e.msg.__kaminCurrent==='number')current(e.msg.__kaminCurrent);
    else window.dispatchEvent(new MessageEvent('message',{data:e.msg}));
    ack(e,true);
  }
  if(!ready){document.addEventListener('DOMContentLoaded',function(){
    ready=true;signalReady();var batch=q;q=[];qBytes=0;for(var j=0;j<batch.length;j++)D(batch[j]);
  })}
  function signalReady(){fetch('/__ipc',{method:'POST',body:JSON.stringify({__kaminReady:true,__view:V,document:d,incarnation:window.__kaminIncarnation})}).catch(function(e){console.warn('KaminIDE readiness failed',e)})}
  if(ready)signalReady();
  window.__kaminDeliver=function(batch){
    if(failed)return;
    for(var i=0;i<batch.length;i++){
      var e=batch[i];
      if(ready){D(e)}else{
        if(e.resumeChat===true&&target&&e.owner===target.owner){
          // Keep one control slot even at capacity. A repeated marker can
          // already be waiting for DOM readiness with newer posts behind it.
          if(q.some(function(item){return item.resumeChat===true&&item.document===e.document}))continue;
          for(var j=0;j<q.length;j++)if(q[j].resumeChat!==true)ack(q[j],false);
          q=[e];qBytes=0;continue;
        }
        var bytes=size(JSON.stringify(e));
        if(q.length>=COUNT||qBytes+bytes>BYTES){ack(e,false)}else{q.push(e);qBytes+=bytes}
      }
    }
  };
  window.__kaminPull=function(){window.__kaminChain=(window.__kaminChain||Promise.resolve())
    .then(function(){return fetch('/__pull/'+V+'?document='+d).then(function(r){return r.json()})
      .then(function(batch){window.__kaminDeliver(batch)}).catch(function(e){console.warn('KaminIDE pull failed',e);alive()})})};
})();</script>
