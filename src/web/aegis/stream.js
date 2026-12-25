/* AegisGuard v0.4 streaming AGX4 codec. No network, no external dependencies.
 * AGX4 v1: magic4 | version1 | chunk_sizeLE32 | sizeLE64 | PBKDF2 salt16 |
 *         nonce_prefix8 | utf8_name_lenLE16 | utf8_name | chunks(AES-GCM+16 tag) |
 *         final AES-GCM(SHA256(plaintext),+16 tag).
 * Authenticated additional data: full header || indexBE32 || kind (0=data,1=final).
 * All chunks use different IVs: prefix8 || indexBE32. Final uses index=N.
 * No more than 256KiB of input plaintext is loaded per data chunk.
 */
(function(g){'use strict';
const enc=new TextEncoder(), dec=new TextDecoder('utf-8',{fatal:true});
const MAGIC=enc.encode('AGX4'), CHUNK=256*1024, MAX_NAME=600;
const K=[
0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
function rr(x,n){return (x>>>n)|(x<<(32-n))}
class SHA256 {
 constructor(){this.h=Uint32Array.from([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);this.block=new Uint8Array(64);this.len=0;this.t=0;this.w=new Uint32Array(64);this.finished=false}
 update(src){if(this.finished)throw Error('hash finalized');for(let p=0;p<src.length;){const n=Math.min(64-this.len,src.length-p);this.block.set(src.subarray(p,p+n),this.len);this.len+=n;p+=n;this.t+=n;if(this.len===64){this._compress();this.len=0}}return this}
 _compress(){const w=this.w,b=this.block;for(let i=0;i<16;i++){let j=i*4;w[i]=((b[j]<<24)|(b[j+1]<<16)|(b[j+2]<<8)|b[j+3])>>>0}for(let i=16;i<64;i++){const a=w[i-15],z=w[i-2];w[i]=(w[i-16]+(rr(a,7)^rr(a,18)^(a>>>3))+w[i-7]+(rr(z,17)^rr(z,19)^(z>>>10)))>>>0}let [a,bb,c,d,e,f,h,k]=this.h;for(let i=0;i<64;i++){const t1=(k+(rr(e,6)^rr(e,11)^rr(e,25))+((e&f)^(~e&h))+K[i]+w[i])>>>0;const t2=((rr(a,2)^rr(a,13)^rr(a,22))+((a&bb)^(a&c)^(bb&c)))>>>0;k=h;h=f;f=e;e=(d+t1)>>>0;d=c;c=bb;bb=a;a=(t1+t2)>>>0}const v=[a,bb,c,d,e,f,h,k];for(let i=0;i<8;i++)this.h[i]=(this.h[i]+v[i])>>>0}
 digest(){if(this.finished)throw Error('hash finalized');this.finished=true;const t=this.t;this.block[this.len++]=0x80;if(this.len>56){this.block.fill(0,this.len);this._compress();this.len=0}this.block.fill(0,this.len,56);let hi=Math.floor(t/0x20000000),lo=(t*8)>>>0;for(let i=0;i<4;i++){this.block[56+i]=(hi>>>((3-i)*8))&255;this.block[60+i]=(lo>>>((3-i)*8))&255}this._compress();const out=new Uint8Array(32);for(let i=0;i<8;i++){const x=this.h[i];for(let j=0;j<4;j++)out[4*i+j]=(x>>>((3-j)*8))&255}return out}
}
function hex(a){return Array.from(a,x=>x.toString(16).padStart(2,'0')).join('')}
function fail(s){throw new Error(s)}
function safeName(s){return (s||'file').replace(/[\\/\0\x00-\x1f]/g,'_').slice(0,180)||'file'}
function concat(...arr){const a=new Uint8Array(arr.reduce((n,v)=>n+v.length,0));let p=0;for(const b of arr){a.set(b,p);p+=b.length}return a}
function u32(n){const b=new Uint8Array(4);new DataView(b.buffer).setUint32(0,n,true);return b}
function view(b){return new DataView(b.buffer,b.byteOffset,b.byteLength)}
function nonce(pre,i){const out=new Uint8Array(12);out.set(pre);new DataView(out.buffer).setUint32(8,i,false);return out}
function aad(header,i,kind){const tail=new Uint8Array(5);const dv=view(tail);dv.setUint32(0,i,false);tail[4]=kind;return concat(header,tail)}
function random(n){if(!g.crypto||!crypto.getRandomValues)fail('安全な乱数生成が利用できません');const b=new Uint8Array(n);crypto.getRandomValues(b);return b}
async function derive(password,salt){if(password.length<12)fail('パスフレーズは12文字以上必要です');if(!g.crypto||!crypto.subtle)fail('WebCryptoが利用できません');const base=await crypto.subtle.importKey('raw',enc.encode(password),'PBKDF2',false,['deriveKey']);return crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt,iterations:220000},base,{name:'AES-GCM',length:256},false,['encrypt','decrypt'])}
function makeHeader(file,salt,pre){if(!Number.isSafeInteger(file.size)||file.size<0)fail('ファイルサイズが大きすぎます');const filename=enc.encode(safeName(file.name));if(filename.length>MAX_NAME)fail('ファイル名が長すぎます');const b=new Uint8Array(43+filename.length),dv=view(b);b.set(MAGIC);b[4]=1;dv.setUint32(5,CHUNK,true);dv.setUint32(9,file.size>>>0,true);dv.setUint32(13,Math.floor(file.size/0x100000000),true);b.set(salt,17);b.set(pre,33);dv.setUint16(41,filename.length,true);b.set(filename,43);return b}
async function readSlice(f,start,end){return new Uint8Array(await f.slice(start,end).arrayBuffer())}
function progress(done,total,fn){if(fn)fn(done,total)}
function aborted(signal){if(signal&&signal.aborted)fail('キャンセルしました')}
async function encryptFile(file,password,emit,onProgress,signal){const salt=random(16),pre=random(8),header=makeHeader(file,salt,pre),key=await derive(password,salt);const n=Math.ceil(file.size/CHUNK);if(n>=0xffffffff)fail('ファイルが大きすぎます');await emit(header);let hash=new SHA256();for(let i=0;i<n;i++){aborted(signal);let p=i*CHUNK;const plain=await readSlice(file,p,Math.min(p+CHUNK,file.size));if(plain.length!==Math.min(CHUNK,file.size-p))fail('入力が途中で変化しました');hash.update(plain);const out=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce(pre,i),additionalData:aad(header,i,0),tagLength:128},key,plain));await emit(out);progress(Math.min((i+1)*CHUNK,file.size),file.size,onProgress);if(i%8===0)await new Promise(r=>setTimeout(r,0))}aborted(signal);if(n===0)progress(0,0,onProgress);const digest=hash.digest();await emit(new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce(pre,n),additionalData:aad(header,n,1),tagLength:128},key,digest)));return {name:safeName(file.name)+'.agx',sha256:hex(digest),bytes:file.size}}
async function inspectHeader(file){if(file.size<91)fail('AGX4形式ではありません');const b=await readSlice(file,0,43);if(b[0]!==65||b[1]!==71||b[2]!==88||b[3]!==52||b[4]!==1)fail('AGX4 v1形式ではありません');const dv=view(b),chunk=dv.getUint32(5,true);if(chunk!==CHUNK)fail('未対応のチャンクサイズ');const length=dv.getUint32(9,true)+dv.getUint32(13,true)*0x100000000;if(!Number.isSafeInteger(length))fail('サイズが大きすぎます');const nameLength=dv.getUint16(41,true);if(nameLength<1||nameLength>MAX_NAME)fail('ファイル名が不正です');const header=await readSlice(file,0,43+nameLength);if(header.length!==43+nameLength)fail('ヘッダーが不完全です');const name=safeName(dec.decode(header.subarray(43)));const n=Math.ceil(length/CHUNK);if(n>=0xffffffff)fail('チャンク数が多すぎます');const expected=header.length+length+16*n+48;if(file.size!==expected)fail('ファイル長が一致しません（欠損・追記の可能性）');return {name,length,n,header,pre:header.slice(33,41),salt:header.slice(17,33)}}
async function decryptFile(file,password,emit,onProgress,signal){const info=await inspectHeader(file);const {name,length,n,header,pre,salt}=info,key=await derive(password,salt);let p=header.length,hash=new SHA256();for(let i=0;i<n;i++){aborted(signal);const plainN=Math.min(CHUNK,length-i*CHUNK);const cipher=await readSlice(file,p,p+plainN+16);if(cipher.length!==plainN+16)fail('暗号化データが不完全です');let plain;try{plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:nonce(pre,i),additionalData:aad(header,i,0),tagLength:128},key,cipher))}catch{fail('パスフレーズが違うか、データが破損しています（チャンク '+(i+1)+'）')}if(plain.length!==plainN)fail('復号サイズが不正です');hash.update(plain);await emit(plain);p+=plainN+16;progress(Math.min((i+1)*CHUNK,length),length,onProgress);if(i%8===0)await new Promise(r=>setTimeout(r,0))}aborted(signal);if(n===0)progress(0,0,onProgress);const final=await readSlice(file,p,p+48);let digest;try{digest=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:nonce(pre,n),additionalData:aad(header,n,1),tagLength:128},key,final))}catch{fail('末尾の認証タグが壊れています')}const actual=hash.digest();if(digest.length!==32||!actual.every((b,i)=>digest[i]===b))fail('元ファイルSHA-256が一致しません');return {name,sha256:hex(actual),bytes:length}}
function ioNative(){return typeof prompt==='function'}
function randomHex(n){return [...random(n)].map(b=>b.toString(16).padStart(2,'0')).join('')}
function call(promptName,value=''){const ret=prompt(promptName,value);if(ret!=='ok')fail('Android保存ブリッジからの応答が不正です: '+String(ret))}
const IO={
 opened:false,pending:null,finished:false,
 open(name){if(this.pending||this.opened)fail('別の保存処理が進行中です');if(!ioNative())fail('Androidアプリで実行してください');return new Promise((resolve,reject)=>{this.pending={resolve,reject};const r=prompt('AG_OPEN:'+safeName(name),'');if(r!=='started'){this.pending=null;reject(new Error('Android保存ブリッジが応答しませんでした。保存処理の接続を確認してください'))}})},
 async openVault(){
   if(this.pending||this.opened)fail('別の保存処理が進行中です');
   if(!ioNative())fail('Androidアプリで実行してください');
   // Tree permission is granted by the user; the app does not scan the filesystem.
   await new Promise((resolve,reject)=>{
     this.pending={resolve,reject,vault:true};
     const r=prompt('AG_TREE:','');
     if(r!=='started'){this.pending=null;reject(new Error('保存フォルダの選択画面を開けません'))}
   });
   const parts=[];
   try {
     for(let i=0;i<10;i++){
       const part=randomHex(12);
       call('AG_DIR:'+part);
       parts.push(part);
     }
     const filename=randomHex(16)+'.agx';
     call('AG_NEW:'+filename);
     this.opened=true;
     this.vaultPath=parts.join('/')+'/'+filename;
     return this.vaultPath;
   }catch(e){try{prompt('AG_ABORT:','')}catch(_){}this.opened=false;throw e}
 },
 ready(ok){const p=this.pending;if(!p)return;this.pending=null;this.opened=!!ok&&!p.vault;if(ok)p.resolve();else p.reject(new Error('保存先の選択がキャンセルされたか、開けませんでした'))},
 async write(chunk){if(!this.opened)fail('保存先が開いていません');const unit=32*1024;for(let p=0;p<chunk.length;p+=unit){const s=chunk.subarray(p,p+unit);let str='';for(let i=0;i<s.length;i++)str+=String.fromCharCode(s[i]);call('AG_CHUNK:',btoa(str))}},
 close(){if(this.opened){call('AG_CLOSE:');this.opened=false}},
 abort(){if(this.opened){try{call('AG_ABORT:')}catch(e){}this.opened=false}}
};
g.AG_ioReady=(ok)=>IO.ready(ok);
g.AegisStream={CHUNK,SHA256,encryptFile,decryptFile,inspectHeader,IO,hex,random,makeHeader,readSlice};
})(globalThis);
