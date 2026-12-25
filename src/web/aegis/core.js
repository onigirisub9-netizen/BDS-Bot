/* AegisGuard 0.3.1: pure offline file processing. No external services. */
(function(global){'use strict';
const utf8=new TextEncoder(), dec=new TextDecoder('utf-8',{fatal:true});
const b64=arr=>{let s='';for(let i=0;i<arr.length;i+=8192)s+=String.fromCharCode(...arr.subarray(i,i+8192));return btoa(s)};
const fromB64=str=>{const raw=atob(str);const b=new Uint8Array(raw.length);for(let i=0;i<b.length;i++)b[i]=raw.charCodeAt(i);return b};
const random=n=>{if(!global.crypto||!crypto.getRandomValues)throw new Error('暗号用の乱数生成が利用できません');const a=new Uint8Array(n);crypto.getRandomValues(a);return a};
const text=b=>dec.decode(b), data=s=>utf8.encode(s);
const cryptoReady=()=>{if(!global.crypto||!crypto.subtle)throw new Error('この端末のWebViewではWebCryptoが利用できません。暗号化・ハッシュには対応WebViewが必要です。')};
const sha256=async b=>{cryptoReady();const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',b));return Array.from(hash,x=>x.toString(16).padStart(2,'0')).join('')};
function autoMode(name){const s=name.toLowerCase();if(s.endsWith('.agx'))return'decrypt';if(/\.(js|cjs)$/.test(s))return'js';if(s.endsWith('.py'))return'py';if(s.endsWith('.json'))return'json';if(/\.(apk|apks|jar|aab)$/.test(s))return'apkcheck';return'encrypt'}
function safeName(name){return (name||'file').replace(/[\\/\0\x00-\x1f]/g,'_').slice(0,220)||'file'}
function fileHeader(original){const nameBytes=data(safeName(original));if(nameBytes.length>1000)throw new Error('ファイル名が長すぎます');const ret=new Uint8Array(2+nameBytes.length);ret[0]=nameBytes.length>>>8;ret[1]=nameBytes.length&255;ret.set(nameBytes,2);return ret}
async function derive(pw,salt){cryptoReady();if(pw.length<12)throw new Error('パスフレーズは12文字以上にしてください');const key=await crypto.subtle.importKey('raw',data(pw),'PBKDF2',false,['deriveKey']);return crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations:220000,hash:'SHA-256'},key,{name:'AES-GCM',length:256},false,['encrypt','decrypt'])}
async function encrypt(bytes,name,pw){const salt=random(16),iv=random(12),key=await derive(pw,salt);const meta=fileHeader(name);const plain=new Uint8Array(meta.length+bytes.length);plain.set(meta);plain.set(bytes,meta.length);const cipher=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},key,plain));const out=new Uint8Array(4+16+12+cipher.length);out.set(data('AGX3'));out.set(salt,4);out.set(iv,20);out.set(cipher,32);return {data:out,name:safeName(name)+'.agx'}}
async function decrypt(bytes,pw){if(bytes.length<4+16+12+2+16||text(bytes.slice(0,4))!=='AGX3')throw new Error('AGX3形式ではありません');const salt=bytes.slice(4,20),iv=bytes.slice(20,32),key=await derive(pw,salt);let payload;try{payload=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv},key,bytes.slice(32)))}catch{throw new Error('パスフレーズが違うか、データが破損しています')}const n=payload[0]*256+payload[1];if(n<1||n>1000||2+n>payload.length)throw new Error('復号データのメタ情報が破損しています');const name=safeName(text(payload.slice(2,2+n)));return {data:payload.slice(2+n),name}}
function jsPack(bytes,level){const original=text(bytes);if(!original.trim())throw new Error('空のコードです');if(/(^|[\n;])\s*(import\s|export\s)/m.test(original))throw new Error('import/export を含む JavaScript モジュールは、この包装方式では扱えません');
const key=random(24),chunk=level==='extreme'?23:level==='strong'?128:Math.max(1,bytes.length),part=[];
for(let start=0;start<bytes.length;start+=chunk){const src=bytes.subarray(start,start+chunk),enc=new Uint8Array(src.length);for(let i=0;i<src.length;i++)enc[i]=level==='balanced'?src[i]:src[i]^key[(start+i)%key.length]^(((start+i)*31)&255);part.push([Math.floor(start/chunk),b64(enc)])}
for(let i=part.length-1;i>0;i--){const r=random(4),j=((r[0]*16777216+r[1]*65536+r[2]*256+r[3])%(i+1));[part[i],part[j]]=[part[j],part[i]]}
const code=''+
'(function(){const k='+JSON.stringify(level==='balanced'?[]:Array.from(key))+';const c='+JSON.stringify(part)+';c.sort((a,b)=>a[0]-b[0]);let a=[];let pos=0;for(const item of c){const b=atob(item[1]);for(let i=0;i<b.length;i++){a.push(k.length?(b.charCodeAt(i)^k[(pos+i)%k.length]^(((pos+i)*31)&255)):b.charCodeAt(i))}pos+=b.length}const code=new TextDecoder().decode(new Uint8Array(a));(0,eval)(code)})();';
return {data:data(code),name:'protected.js',textPreview:code.slice(0,4500)} }
function pyPack(bytes,level){const src=text(bytes);if(!src.trim())throw new Error('空のコードです');if(src.includes('\u0000'))throw new Error('不正なPythonテキストです');
// Preserve interpreter encoding for any UTF-8 source; wrapper recovers exact bytes.
const key=random(24),parts=[],chunk=level==='extreme'?44:level==='strong'?256:Math.max(1,bytes.length);
for(let p=0;p<bytes.length;p+=chunk){const b=bytes.slice(p,p+chunk),enc=new Uint8Array(b.length);for(let i=0;i<b.length;i++)enc[i]=level==='balanced'?b[i]:b[i]^key[(p+i)%key.length]^(((p+i)*31)&255);parts.push([Math.floor(p/chunk),b64(enc)])}
const k=level==='balanced'?[]:Array.from(key);const blocks=JSON.stringify(parts);
const code='import base64 as _ag_b64\n_ag_k='+JSON.stringify(k)+'\n_ag_c='+blocks+'\n_ag_c.sort(key=lambda x:x[0])\n_ag_out=bytearray()\nfor _,_ag_part in _ag_c:\n _ag_b=_ag_b64.b64decode(_ag_part)\n for _ag_v in _ag_b:\n  _ag_p=len(_ag_out)\n  _ag_out.append(_ag_v^_ag_k[_ag_p%len(_ag_k)]^((_ag_p*31)&255) if _ag_k else _ag_v)\n_ag_code=compile(bytes(_ag_out),"<aegisguard>","exec")\ndel _ag_c,_ag_k,_ag_out,_ag_b64,_ag_part,_ag_b,_ag_v,_ag_p\nexec(_ag_code,globals(),globals())\n';
return {data:data(code),name:'protected.py',textPreview:code.slice(0,4500)}}
async function process(bytes,name,mode,level,pw){if(!(bytes instanceof Uint8Array))throw new Error('Invalid input');if(bytes.length>8*1024*1024)throw new Error('8MiBまでです');const ext=name.toLowerCase();
if(mode==='encrypt')return encrypt(bytes,name,pw);
if(mode==='decrypt')return decrypt(bytes,pw);
if(mode==='js'){if(bytes.length>512*1024)throw new Error('JavaScript包装は512KiBまでです');if(!/\.(js|cjs)$/.test(ext))throw new Error('JS包装は .js / .cjs 専用です');const v=jsPack(bytes,level);v.name=safeName(name.replace(/\.(js|cjs)$/i,''))+'.protected.js';return v}
if(mode==='py'){if(bytes.length>512*1024)throw new Error('Python包装は512KiBまでです');if(!ext.endsWith('.py'))throw new Error('Python包装は .py 専用です');const v=pyPack(bytes,level);v.name=safeName(name.replace(/\.py$/i,''))+'.protected.py';return v}
if(mode==='json'){if(!ext.endsWith('.json'))throw new Error('JSON圧縮は .json 専用です');const source=text(bytes);JSON.parse(source);let packed='',quoted=false,escaped=false;for(const ch of source){if(quoted){packed+=ch;if(escaped)escaped=false;else if(ch==='\\')escaped=true;else if(ch==='"')quoted=false;}else{if(ch==='"'){quoted=true;packed+=ch}else if(!/[\t\r\n ]/.test(ch))packed+=ch}}return {data:data(packed),name:safeName(name.replace(/\.json$/i,''))+'.compact.json',textPreview:packed.slice(0,4500)}}
if(mode==='inspect')return {data:bytes.slice(),name:safeName(name),textPreview:'分析のみ（ファイル内容は変更していません）'};
throw new Error('不明なモードです')}
global.Aegis={autoMode,process,b64,fromB64,sha256,encrypt,decrypt,jsPack,pyPack};
})(globalThis);
