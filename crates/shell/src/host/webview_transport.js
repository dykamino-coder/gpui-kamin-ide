<script>// Транспорт документа: ограниченные очереди, порядок POST и ACK после dispatch.
(function () {
  var s=window.__kaminInitialState,n=0,d=window.__kaminDocument,V=__VIEW__;
  var target=window.__kaminTarget,serial=0,out=[],outBytes=0,sending=false;
  // Includes base64 attachments and their envelope; native uses the same ceiling.
  var LIMIT=33554432,COUNT=512,BYTES=67108864;
  function size(v){return new TextEncoder().encode(v).length}
  function send(){
    if(sending||!out.length)return;
    sending=true;
    var item=out[0];
    var request;
    try{request=fetch('/__ipc',{method:'POST',body:item.body})}catch(error){request=Promise.reject(error)}
    Promise.resolve(request)
      .then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);return r.text()})
      .then(function(t){if(t!=='ok')throw new Error('message refused')})
      .then(function(){out.shift();outBytes-=item.bytes;sending=false;send()},function(e){
        // Retry the identical sequence: native accepts duplicates without dispatching twice.
        console.warn('KaminIDE postMessage: retrying',e);
        setTimeout(function(){sending=false;send()},250);
      });
  }
  function P(o){
    o.__view=V;o.document=d;o.transportSequence=serial+1;
    var body=JSON.stringify(o),bytes=size(body);
    if(bytes>LIMIT||out.length>=COUNT||outBytes+bytes>BYTES){
      throw new RangeError('KaminIDE postMessage: message or queue capacity exceeded');
    }
    ++serial;out.push({body:body,bytes:bytes});outBytes+=bytes;send();return true;
  }
  var pending=null,busy=false,retry=null;
  function S(){
    if(busy||!pending)return;
    var o=pending;pending=null;busy=true;
    Promise.resolve().then(function(){return fetch('/__ipc',{method:'POST',body:o})})
      .then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);return r.text()})
      .then(function(t){if(t!=='ok')throw new Error('snapshot rejected')})
      .then(function(){busy=false;S()},function(e){
        busy=false;console.warn('KaminIDE setState: retrying snapshot',e);
        if(pending){S()}else{
          var v=JSON.parse(o);v.sequence=++n;pending=JSON.stringify(v);
          retry=setTimeout(function(){retry=null;S()},500);
        }
      });
  }
  var api={postMessage:function(m){P({__kaminWebview:true,msg:m})},
    getState:function(){return s},setState:function(v){
      var j=JSON.stringify(v);
      if(j!==undefined&&size(j)>__STATE_LIMIT__){throw new RangeError('KaminIDE setState: snapshot exceeds __STATE_LIMIT__ UTF-8 bytes')}
      pending=JSON.stringify({__view:V,__kaminState:true,document:d,sequence:++n,state:j===undefined?undefined:JSON.parse(j)});
      s=v;if(retry){clearTimeout(retry);retry=null}S();return v;
    }};
  window.acquireVsCodeApi=function(){return api};
  var q=[],qBytes=0,ready=document.readyState!=='loading';
  function ack(e,accepted){
    try{P({__kaminWebview:true,msg:{__kaminAck:true,owner:e.owner,document:e.document,sequence:e.sequence,accepted:accepted}})}
    catch(error){console.warn('KaminIDE ACK capacity exceeded; sender will not receive success',error)}
  }
  function matches(e){return target&&e.owner===target.owner&&e.document===target.document}
  function D(e){
    if(!matches(e)){ack(e,false);return}
    window.dispatchEvent(new MessageEvent('message',{data:e.msg}));ack(e,true);
  }
  if(!ready){document.addEventListener('DOMContentLoaded',function(){
    ready=true;signalReady();var batch=q;q=[];qBytes=0;for(var j=0;j<batch.length;j++)D(batch[j]);
  })}
  function signalReady(){fetch('/__ipc',{method:'POST',body:JSON.stringify({__kaminReady:true,__view:V,document:d,incarnation:window.__kaminIncarnation})}).catch(function(e){console.warn('KaminIDE readiness failed',e)})}
  if(ready)signalReady();
  window.__kaminDeliver=function(batch){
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
