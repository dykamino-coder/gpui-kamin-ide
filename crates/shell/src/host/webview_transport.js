<script>// Транспорт документа: ограниченные очереди, порядок POST и ACK после dispatch.
(function () {
  var s=window.__kaminInitialState,n=0,d=window.__kaminDocument,V=__VIEW__;
  var target=window.__kaminTarget,serial=0,out=[],outBytes=0,sending=false,failed=false,failedReason='';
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
      if(reload){var b=document.createElement('button');b.textContent='Reload';b.onclick=function(){location.reload()};el.appendChild(b)}
    }catch(e){/* no DOM yet: the flag above still reports it */}
  }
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
    var item=out[0];
    if(document===d&&item&&item.sequence===sequence&&item.complete)item.complete(result,true);
  };

  function send(){
    if(failed||sending||!out.length)return;
    sending=true;
    var item=out[0],finished=false,controller=new AbortController();
    // A late delivery is transient: native dedups by sequence, so retrying the same
    // item is safe. Report it instead of failing the document. 20 s: the banner is
    // up before native can expire a dispatched item (25 s after dispatch).
    if(!item.deadline)item.deadline=setTimeout(function(){
      console.error('KaminIDE transport delayed',V,item.sequence,'delivery deadline');
      banner('Chat view is not reaching KaminIDE (delivery deadline); retrying',false);
    },20000);
    var timer=setTimeout(function(){complete('timeout');controller.abort()},2000),request;
    function complete(status,native){
      if((finished&&!native)||failed||out[0]!==item)return;finished=true;clearTimeout(timer);sending=false;
      if(status==='ok'||status==='expired'){
        // expired: the host gave up waiting for this item's outcome. It is not
        // redelivered (it may have run); later items still go out, in order.
        // The page owns the caller (invoke, submission): it must fail visibly.
        if(status==='expired'){
          console.error('KaminIDE transport expired',V,item.sequence,'outcome unknown');
          try{var sent=JSON.parse(item.body);if(window.__kaminDeliveryExpired)window.__kaminDeliveryExpired(sent.msg)}
          catch(e){console.error('KaminIDE expiry report failed',e)}
        }
        if(window.__kaminTransportBanner)banner(null);
        clearTimeout(item.deadline);out.shift();outBytes-=item.bytes;send();return;
      }
      if(status==='cancelled'){fail(item,'document cancelled');return}
      // Capacity belongs to the shared receiver, not to this document's fault budget.
      // Native does not return busy after accepting this serial.
      if(status==='pending')item.poll=true;
      // Only an explicit refusal is terminal; a hung or failed POST (timeout, error)
      // is transient and retried under the same sequence.
      if(status==='rejected'&&++item.attempts>=8){fail(item,'delivery refused');return}
      setTimeout(send,250);
    }
    item.complete=complete;
    var body=item.poll?JSON.stringify({__kaminStatus:true,__view:V,document:d,transportSequence:item.sequence}):item.body;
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
  window.__kaminHandoff=function(token){
    if(sealed!==null)return;sealed=token;
    if(retry){clearTimeout(retry);retry=null}
    var body=JSON.stringify({token:token,document:d,sequence:++n,state:stateJson===undefined?undefined:JSON.parse(stateJson)});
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
      .then(function(t){if(t!=='ok')throw new Error('snapshot rejected')})
      .then(function(){busy=false;S()},function(e){
        busy=false;if(sealed!==null)return;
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
  var q=[],qBytes=0,ready=document.readyState!=='loading';
  function ack(e,accepted){
    try{P({__kaminWebview:true,msg:{__kaminAck:true,owner:e.owner,document:e.document,sequence:e.sequence,accepted:accepted}})}
    catch(error){console.warn('KaminIDE ACK capacity exceeded; sender will not receive success',error)}
  }
  function matches(e){return target&&e.owner===target.owner&&e.document===target.document}
  function D(e){
    // Once reverse delivery has failed, reject BEFORE any extension listener can run.
    // An action dispatched before failure may have an uncertain ACK; it is never replayed here.
    if(failed)return;
    if(!matches(e)){ack(e,false);return}
    window.dispatchEvent(new MessageEvent('message',{data:e.msg}));ack(e,true);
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
      if(!matches(e)){ack(e,false);continue}
      if(ready){D(e)}else{
        var bytes=size(JSON.stringify(e));
        if(q.length>=COUNT||qBytes+bytes>BYTES){ack(e,false)}else{q.push(e);qBytes+=bytes}
      }
    }
  };
  window.__kaminPull=function(){window.__kaminChain=(window.__kaminChain||Promise.resolve())
    .then(function(){return fetch('/__pull/'+V+'?document='+d).then(function(r){return r.json()})
      .then(function(batch){window.__kaminDeliver(batch)}).catch(function(e){console.warn('KaminIDE pull failed',e)})})};
})();</script>
