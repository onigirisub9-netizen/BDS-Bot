(function(){
var REPO='onigirisub9-netizen/BDS-Bot', API='https://api.github.com/repos/'+REPO;
function el(t,a,c){var e=document.createElement(t);for(var k in a)e.setAttribute(k,a[k]);if(c!=null)e.textContent=c;return e}
function mb(n){return (n/1048576).toFixed(1)+' MB'}
var NAMES={'bds-bot.apk':'Android','bds-bot.ipa':'iPhone・iPad・Mac','bds-bot-windows.zip':'Windows','bds-bot-linux-x64.tar.gz':'Linux(x64)','bds-bot-linux-arm64.tar.gz':'Linux(arm64)','bds-bot-termux.tar.gz':'Termux','SHA256SUMS.txt':'チェックサム'};
var dl=document.getElementById('dl');
if(dl){fetch(API+'/releases/latest').then(function(r){return r.json()}).then(function(rel){
  dl.textContent='';var v=document.getElementById('ver');if(v&&rel.tag_name)v.textContent='最新の版: '+rel.tag_name;
  (rel.assets||[]).sort(function(a,b){return Object.keys(NAMES).indexOf(a.name)-Object.keys(NAMES).indexOf(b.name)}).forEach(function(a){
    var x=el('a',{href:a.browser_download_url});x.appendChild(el('span',{},(NAMES[a.name]||a.name)));x.appendChild(el('small',{},a.name+' · '+mb(a.size)));dl.appendChild(x)});
}).catch(function(){dl.innerHTML='';var x=el('a',{href:'https://github.com/'+REPO+'/releases/latest'},'GitHub の Releases から');dl.appendChild(x)})}
function kindOf(i){var l=(i.labels||[]).map(function(x){return x.name});return l}
function render(box,items){box.textContent='';var n=0;items.forEach(function(i){if(i.pull_request)return;n++;
  var a=el('a',{class:'item',href:i.html_url});var l=kindOf(i);
  l.forEach(function(t){var c='tag'+(t==='claude'?' ai':t==='bug'?' bug':'');a.appendChild(el('span',{class:c},t==='claude'?'AI 対応中':t))});
  a.appendChild(el('strong',{},'#'+i.number+' '+i.title));a.appendChild(el('div',{class:'note'},new Date(i.created_at).toLocaleDateString('ja-JP')+' · コメント '+i.comments));box.appendChild(a)});
  if(!n)box.appendChild(el('p',{class:'note'},'まだありません'))}
function load(box,state,max){box.innerHTML='<p class="note">読み込み中…</p>';fetch(API+'/issues?state='+state+'&per_page='+(max||30)).then(function(r){return r.json()}).then(function(j){render(box,Array.isArray(j)?j:[])}).catch(function(){box.innerHTML='<p class="note">読み込めませんでした</p>'})}
var rc=document.getElementById('recent');if(rc)load(rc,'open',5);
var is=document.getElementById('issues');if(is){load(is,'open');document.querySelectorAll('[data-f]').forEach(function(b){b.onclick=function(){load(is,b.getAttribute('data-f'))}})}
var f=document.getElementById('reqForm');
if(f)f.onsubmit=function(e){e.preventDefault();var k=document.getElementById('kind').value;
  var lab={bug:'bug',feature:'enhancement',question:'question'}[k];
  var body=document.getElementById('body').value+'\n\n---\n端末・版: '+(document.getElementById('env').value||'(なし)')+'\n(サイトのフォームから送信)';
  var u='https://github.com/'+REPO+'/issues/new?labels='+encodeURIComponent(lab)+'&title='+encodeURIComponent(document.getElementById('title').value)+'&body='+encodeURIComponent(body);
  window.open(u,'_blank','noopener')};
})();
