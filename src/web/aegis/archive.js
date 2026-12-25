/* AegisGuard v0.4.4: offline, explicit file / archive source selection.
 * APK/JAR scanner is READ ONLY. Built APKs are never modified, so existing
 * installation identity / code signing remains unchanged.
 * JSZip is used only for unsigned source ZIP processing under strict limits.
 */
(function(g){'use strict';
const LIMIT_ZIP=32*1024*1024, LIMIT_EXPANDED=128*1024*1024, LIMIT_INDEX=24*1024*1024;
const decoder=new TextDecoder();
function fail(s){throw Error(s)}
function uint(b,p){return new DataView(b.buffer,b.byteOffset,b.byteLength).getUint32(p,true)}
function u16(b,p){return b[p]|(b[p+1]<<8)}
function normName(name){return String(name||'').replaceAll('\\','/').replace(/^\/+/, '');}
function safePath(name){const parts=name.endsWith('/')?name.slice(0,-1).split('/'):name.split('/');return !!name&&!name.startsWith('/')&&!name.includes('\\')&&!parts.some(x=>x==='..'||x==='')&&!name.includes('\0')}
function globRegex(pat){
 if(!pat||pat.length>240||pat.includes('..')||pat[0]==='/'||pat.includes('\\'))fail('ZIP内の対象パスを正しく入力してください');
 // glob accepts '*' within components and '**' across directories; exact path is preferred.
 let s='^';for(let i=0;i<pat.length;i++){let c=pat[i];if(c==='*'){if(pat[i+1]==='*'){s+='.*';i++}else s+='[^/]*'}else if(c==='?')s+='[^/]';else s+=c.replace(/[|\\{}()[\]^$+?.]/g,'\\$&')}return new RegExp(s+'$')
}
async function scanIndex(file){
 if(file.size<22)fail('ZIP/APKではありません（EOCDがありません）');
 const tail=await file.slice(Math.max(0,file.size-65557)).arrayBuffer(),b=new Uint8Array(tail);let e=-1;
 for(let p=b.length-22;p>=0;p--){if(uint(b,p)===0x06054b50&&p+22+u16(b,p+20)===b.length){e=p;break}}
 if(e<0)fail('ZIP中央ディレクトリが見つかりません');
 const entries=u16(b,e+10),n=u16(b,e+8),size=uint(b,e+12),start=uint(b,e+16);
 if(n!==entries)fail('分割ZIPには対応していません');
 if(entries===65535||start===0xffffffff||size===0xffffffff)fail('ZIP64は現在の解析モードでは非対応です');
 if(size>LIMIT_INDEX)fail('ZIPのファイル一覧が24MiBを超えるため、この端末では解析しません');
 if(start+size>file.size||entries>60000)fail('ZIP中央ディレクトリが不正です');
 const cb=new Uint8Array(await file.slice(start,start+size).arrayBuffer());
 let p=0;const listing=[];
 for(let i=0;i<entries;i++){
  if(p+46>cb.length||uint(cb,p)!==0x02014b50)fail('ZIP中央ディレクトリが破損しています');
  const sizeName=u16(cb,p+28),extra=u16(cb,p+30),comment=u16(cb,p+32),end=p+46+sizeName+extra+comment;
  if(end>cb.length)fail('ZIPのファイル名が破損しています');
  const name=decoder.decode(cb.subarray(p+46,p+46+sizeName));
  listing.push({name,size:uint(cb,p+24),compressed:uint(cb,p+20),method:u16(cb,p+10)});
  p=end;
 }
 // Android v2/v3 signatures reside outside the ZIP members, just before central directory.
 let apkSigBlock=false;
 if(start>=24){const magic=new Uint8Array(await file.slice(start-16,start).arrayBuffer());apkSigBlock=decoder.decode(magic)==='APK Sig Block 42'}
 return {entries:listing,apkSigBlock,zip64:false};
}
async function scanArchive(file,filter=''){
 const {entries,apkSigBlock}=await scanIndex(file);
 const q=String(filter||'').toLowerCase(),matched=entries.filter(x=>!q||x.name.toLowerCase().includes(q));
 const dex=entries.filter(x=>/(^|\/)classes\d*\.dex$/i.test(x.name));
 const lib=entries.filter(x=>/^lib\/[^/]+\/[^/]+\.so$/i.test(x.name));
 const sig=entries.filter(x=>/^META-INF\/[^/]+\.(RSA|DSA|EC|SF)$/i.test(x.name));
 const apk=entries.some(x=>x.name==='AndroidManifest.xml'&&dex.length>0);
 const stat=[
  '入力: '+file.name,'サイズ: '+file.size.toLocaleString()+' B',
  '種類: '+(apk?'Android APK':'ZIP/JAR等のアーカイブ'),
  'ZIP項目数: '+entries.length,'DEX: '+dex.length+' / .so: '+lib.length,
  'APK Signing Block（v2/v3等の格納領域）: '+(apkSigBlock?'あり（署名の有効性は未検証）':'なし'),
  'META-INF署名関連ファイル: '+sig.length,
  '対象に一致する項目: '+matched.length,
  '',...matched.slice(0,100).map(x=>'• '+x.name+' ['+x.size.toLocaleString()+' B]'),
  matched.length>100?'…以降省略（最大100項目表示）':'',
  '', '【動作維持】この検査は元APKやJARの内容を1バイトも変更しません。難読化ではありません。',
  'APKを実行可能なまま本格的に難読化するには元プロジェクトでR8を有効化し、再ビルド・署名・実機テストが必要です。'
 ];
 return stat.join('\n');
}
function requireJSZip(){if(typeof g.JSZip!=='function')fail('内蔵ZIPエンジンを読み込めませんでした');return g.JSZip}
async function loadSourceZip(file){
 if(file.size>LIMIT_ZIP)fail('ソースZIP加工は32MiBまでです。APK等の大容量ファイルは検査またはAGX4を使用してください');
 if(!/\.zip$/i.test(file.name))fail('ソースZIPの指定加工は .zip のみ対応します（署名済みAPK/JAR等は改変しません）');
 const zip=await requireJSZip().loadAsync(await file.arrayBuffer());
 const names=Object.keys(zip.files);if(names.length>15000)fail('ZIPの項目数が多すぎます');
 let expanded=0;for(const n of names){if(!safePath(n))fail('ZIP内に安全でないパスがあります: '+n);const f=zip.files[n];const sz=f._data?.uncompressedSize||0;expanded+=sz;if(expanded>LIMIT_EXPANDED)fail('展開後の総容量が128MiBを超えます')}
 if(names.some(n=>/^META-INF\/[^/]+\.(RSA|DSA|EC|SF)$/i.test(n)))fail('署名付きアーカイブは自動変更しません。元ソースから再ビルドしてください');
 return zip;
}
function jsSafe(src){
 // XOR / indirect-eval wrapping does NOT preserve ESM/CommonJS lexical semantics.
 if(/(^|[;\n\r])\s*(?:import\s|export\s)/m.test(src)||/\b(?:require\s*\(|module\.exports|exports\.)/.test(src))fail('モジュール式JavaScriptは実行互換を保てない可能性があるため対象から除外します');
 if(/\b(?:import\s*\(|new\s+Worker\s*\()/.test(src))fail('動的import・Workerを使うコードは包装しません');
}
async function protectSelected(file,pattern,level){
 const zip=await loadSourceZip(file),match=globRegex(pattern);
 const names=Object.keys(zip.files).filter(x=>!zip.files[x].dir&&match.test(x));
 if(names.length===0)fail('指定パスに一致するファイルがZIP内にありません');
 if(names.length>100)fail('変更対象が100件超です。対象パスをより限定してください');
 const log=[];
 for(const name of names){
  const ext=name.toLowerCase();let mode;
  if(/\.(js|cjs)$/.test(ext))mode='js';else if(ext.endsWith('.py'))mode='py';else if(ext.endsWith('.json'))mode='json';else fail('この形式のZIP内部変換には対応していません: '+name);
  const bytes=await zip.files[name].async('uint8array');
  if(bytes.length>512*1024)fail('変更対象が512KiBを超えます: '+name);
  if(mode==='js')jsSafe(decoder.decode(bytes));
  const res=await g.Aegis.process(bytes,name,mode,level,'');
  zip.file(name,res.data);log.push(name+' ('+bytes.length+'→'+res.data.length+' B)');
 }
 const out=await zip.generateAsync({type:'uint8array',compression:'DEFLATE',compressionOptions:{level:6}});
 if(out.length>LIMIT_EXPANDED)fail('変換後ZIPが大きすぎます');
 return {data:out,name:file.name.replace(/\.zip$/i,'')+'.protected.zip',changed:log};
}
function findMatchingBrace(s,open){
 let depth=0,quote=null,line=false,block=false;
 for(let i=open;i<s.length;i++){
  const c=s[i],n=s[i+1];
  if(line){if(c==='\n')line=false;continue}
  if(block){if(c==='*'&&n==='/'){block=false;i++}continue}
  if(quote){if(c==='\\'){i++;continue}if(c===quote)quote=null;continue}
  if(c==='"'||c==="'"||c==='`'){quote=c;continue}
  if(c==='/'&&n==='/'){line=true;i++;continue}
  if(c==='/'&&n==='*'){block=true;i++;continue}
  if(c==='{')depth++;
  if(c==='}'&&--depth===0)return i;
 }
 fail('Gradle buildTypes.release の閉じ括弧が見つかりません');
}
function patchGradle(content,kotlin){
 const m=/\bbuildTypes\s*\{/g.exec(content);if(!m)fail('buildTypes { } が見つかりません（手動でR8設定してください）');
 const open=m.index+m[0].lastIndexOf('{'),end=findMatchingBrace(content,open),inside=content.slice(open+1,end);
 const pattern=kotlin?/(?:\bgetByName\s*\(\s*["']release["']\s*\)|\bnamed\s*\(\s*["']release["']\s*\)|\brelease)\s*\{/:/\brelease\s*\{/;
 const r=pattern.exec(inside);if(!r)fail('buildTypes内にrelease { } が見つかりません');
 const releaseOpen=open+1+r.index+r[0].lastIndexOf('{'),releaseEnd=findMatchingBrace(content,releaseOpen);
 if(content.includes('aegisguard-rules.pro'))fail('すでにAegisGuardのR8設定が組み込まれています');
 const addition=kotlin? '\n                        isMinifyEnabled = true\n            isShrinkResources = true\n            proguardFiles("aegisguard-rules.pro")\n' : '\n                        minifyEnabled true\n            shrinkResources true\n            proguardFiles "aegisguard-rules.pro"\n';
 return content.slice(0,releaseEnd)+addition+content.slice(releaseEnd);
}
const RULES=`-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod
-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }
-keepclasseswithmembernames class * { native <methods>; }
`;
async function patchAndroidProject(file,moduleName){
 const zip=await loadSourceZip(file);const names=Object.keys(zip.files).filter(x=>!zip.files[x].dir);
 const module=String(moduleName||'app').trim();if(!/^[A-Za-z0-9_-]{1,64}$/.test(module))fail('モジュール名は app のような英数字にしてください');
 const builds=names.filter(x=>x.endsWith('/'+module+'/build.gradle')||x.endsWith('/'+module+'/build.gradle.kts')||x===module+'/build.gradle'||x===module+'/build.gradle.kts');
 if(builds.length!==1)fail('Android '+module+' モジュールの build.gradle(.kts) が一意に見つかりません');
 const path=builds[0],kts=path.endsWith('.kts'),old=await zip.files[path].async('string');
 if(!/com\.android\.application|alias\s*\(/.test(old))fail('Androidアプリプロジェクトであることを確認できません（Gradle plugins を確認）');
 const base=path.slice(0,path.lastIndexOf('/')+1);
 const prior=names.filter(x=>x.toLowerCase().endsWith('.pro'));
 for(const n of prior){let contents=await zip.files[n].async('string');if(/^\s*-dontobfuscate\b/m.test(contents))fail(n+'に -dontobfuscate が設定されています。手動でルールを整理してください')}
 const updated=patchGradle(old,kts);
 zip.file(base+'build.gradle.aegisguard.bak',old);
 zip.file(path,updated);
 zip.file(base+'aegisguard-rules.pro',RULES);
 const doc=`# 玄盾：Android 工程混淆配置

已修改文件：${path}
新增配置：${base}aegisguard-rules.pro
备份：${base}build.gradle.aegisguard.bak

当前文件是源代码 ZIP，不是可安装 APK。请使用 Android SDK 和 Gradle 重新构建正式版，并进行签名与设备测试。
构建命令示例：./gradlew :${module}:assembleRelease

R8 可能影响反射、JNI、序列化和动态加载。请依据实际工程添加相应的保留规则。
`; 
 const first=path.slice(0,Math.max(0,path.length-(module.length+'build.gradle'.length))); // default root readability only
 zip.file('玄盾_R8_说明.md',doc);
 const out=await zip.generateAsync({type:'uint8array',compression:'DEFLATE',compressionOptions:{level:6}});
 if(out.length>LIMIT_EXPANDED)fail('R8設定入りソースZIPが大きすぎます');
 return {data:out,name:file.name.replace(/\.zip$/i,'')+'.R8-project.zip',changed:[path,base+'aegisguard-rules.pro']};
}

// HAN2 source archive: every original ZIP entry is assigned a random Han filename.
// The password-encrypted map is the only way to restore the original path names.
// File contents are independently AES-GCM encrypted and authenticated; restoration returns exact bytes. NOT a runnable APK/JAR.
const HAN_INDEX='密函/目录';
const HAN_LETTERS=Array.from('山水云川林风雨雷月星花雪竹海龙凤玄墨青玉金木火土光影辰夜霜霞谷岩泽峰泉石松鹤鸿燕瑞启宁鸿文华安平灵曜渊隐藏卷书字印甲乙丙丁戊己庚辛壬癸');
const HAN_AAD=new TextEncoder().encode('AegisGuard-HAN2-index');
function hanRandom(n){if(!g.crypto||!crypto.getRandomValues)fail('暗号学的乱数生成が必要です');const a=new Uint8Array(n);crypto.getRandomValues(a);return a}
function hanName(){const a=hanRandom(16);return Array.from(a,x=>HAN_LETTERS[x%HAN_LETTERS.length]).join('')}
function hanHash(data){if(!g.AegisStream?.SHA256)fail('SHA-256エンジンがありません');return g.AegisStream.hex(new g.AegisStream.SHA256().update(data).digest())}
async function hanKey(password,salt){
 if(typeof password!=='string'||password.length<12)fail('漢字名保護には12文字以上のパスフレーズが必要です');
 if(!g.crypto?.subtle)fail('WebCryptoが必要です');
 const text=new TextEncoder(),k=await crypto.subtle.importKey('raw',text.encode(password),'PBKDF2',false,['deriveKey']);
 return crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt,iterations:220000},k,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
async function hanSeal(map,password){
 const salt=hanRandom(16),iv=hanRandom(12),key=await hanKey(password,salt);
 const plain=new TextEncoder().encode(JSON.stringify(map));
 const cipher=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:HAN_AAD,tagLength:128},key,plain));
 const out=new Uint8Array(4+16+12+cipher.length);out.set([72,65,78,50]);out.set(salt,4);out.set(iv,20);out.set(cipher,32);return out;
}
async function hanUnseal(enc,password){
 if(enc.length<50||String.fromCharCode(...enc.slice(0,4))!=='HAN2')fail('漢字名の対応表が不正です');
 const key=await hanKey(password,enc.slice(4,20));
 let buf;try{buf=await crypto.subtle.decrypt({name:'AES-GCM',iv:enc.slice(20,32),additionalData:HAN_AAD,tagLength:128},key,enc.slice(32))}catch{fail('パスフレーズが違うか、漢字名対応表が改ざんされています')}
 let map;try{map=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buf))}catch{fail('漢字名対応表の内容が不正です')}
 if(map?.format!=='HAN2'||!Array.isArray(map.files)||!Array.isArray(map.dirs))fail('漢字名対応表の形式が不正です');return map;
}
async function hanProtectArchive(file,password){
 let zip,single=false;
 if(/\.zip$/i.test(file.name))zip=await loadSourceZip(file);
 else{
  if(file.size>16*1024*1024)fail('漢字モードの単一ファイルは16MiBまでです。大容量はAGX4モードを使用してください');
  if(!safePath(file.name)||file.name.includes('/'))fail('単一ファイルの名前が不正です');
  zip=new (requireJSZip())();zip.file(file.name,new Uint8Array(await file.arrayBuffer()),{binary:true});single=true;
 }
 const names=Object.keys(zip.files),out=new (requireJSZip())();
 const payloadSecret=hanRandom(32),payloadKey=await crypto.subtle.importKey('raw',payloadSecret,'AES-GCM',false,['encrypt','decrypt']);
 const map={format:'HAN2',version:2,single,secret:Array.from(payloadSecret),files:[],dirs:[]},used=new Set();
 for(const name of names){const entry=zip.files[name];
  if(entry.dir){map.dirs.push(name);continue}
  let chinese;do{chinese='密函/'+hanName()+'/'+hanName()}while(used.has(chinese));used.add(chinese);
  const bytes=await entry.async('uint8array');
  if(bytes.length>16*1024*1024)fail('漢字モードは1ファイル16MiBまでです。大容量ファイルはAGX4モードを使用してください');
  const iv=hanRandom(12);
  const encrypted=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(chinese),tagLength:128},payloadKey,bytes));
  out.file(chinese,encrypted,{binary:true,date:entry.date,createFolders:true});
  map.files.push({original:name,alias:chinese,iv:Array.from(iv),sha256:hanHash(bytes)});
 }
 out.file(HAN_INDEX,await hanSeal(map,password),{binary:true,createFolders:true});
 const data=await out.generateAsync({type:'uint8array',compression:'DEFLATE',compressionOptions:{level:6}});
 if(data.length>LIMIT_EXPANDED)fail('変換後のZIPが128MiBを超えます');
 return {data,name:'汉字保护归档.han.zip',changed:['ファイル名の漢字化: '+map.files.length+' 件','元ファイルは暗号化保管し、復元時にバイト単位で復元']};
}
async function hanRestoreArchive(file,password){
 const zip=await loadSourceZip(file),index=zip.file(HAN_INDEX);if(!index)fail('漢字名対応表がありません');
 const map=await hanUnseal(await index.async('uint8array'),password),out=new (requireJSZip())();
 if(!Array.isArray(map.secret)||map.secret.length!==32||map.secret.some(x=>!Number.isInteger(x)||x<0||x>255))fail('暗号化鍵情報が不正です');
 const payloadKey=await crypto.subtle.importKey('raw',new Uint8Array(map.secret),'AES-GCM',false,['decrypt']);
 if(map.files.length>15000||map.dirs.length>15000)fail('対応表の項目数が多すぎます');
 const seenOrig=new Set(),seenAlias=new Set();
 for(const e of map.files){
  if(typeof e.original!=='string'||!safePath(e.original)||typeof e.alias!=='string'||!e.alias.startsWith('密函/')||!safePath(e.alias)||seenOrig.has(e.original)||seenAlias.has(e.alias)||e.alias===HAN_INDEX||!Array.isArray(e.iv)||e.iv.length!==12||e.iv.some(x=>!Number.isInteger(x)||x<0||x>255)||!(/^[0-9a-f]{64}$/.test(e.sha256)))fail('対応表のファイル名またはハッシュが不正です');
  seenOrig.add(e.original);seenAlias.add(e.alias);
  const f=zip.file(e.alias);if(!f)fail('暗号化アーカイブ内で不足しているファイルがあります');
  const ciphertext=await f.async('uint8array');let bytes;
  try{bytes=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:new Uint8Array(e.iv),additionalData:new TextEncoder().encode(e.alias),tagLength:128},payloadKey,ciphertext))}
  catch{fail('暗号化ファイルの改ざんを検出しました: '+e.alias)}
  if(hanHash(bytes)!==e.sha256)fail('ファイルの改ざんを検出しました: '+e.alias);
  out.file(e.original,bytes,{binary:true,createFolders:true});
 }
 for(const n of map.dirs){if(typeof n!=='string'||!n.endsWith('/')||!safePath(n))fail('対応表のフォルダ名が不正です');out.folder(n.slice(0,-1))}
 // A malicious archive cannot smuggle additional files that the encrypted manifest does not cover.
 for(const [n,f] of Object.entries(zip.files)){if(!f.dir&&n!==HAN_INDEX&&!seenAlias.has(n))fail('対応表にない余分なファイルを検出しました')}
 if(map.single===true){
  if(map.files.length!==1||map.dirs.length!==0||map.files[0].original.includes('/'))fail('単一ファイルの対応表が不正です');
  const only=map.files[0];
  return {data:await out.file(only.original).async('uint8array'),name:only.original,changed:['元のファイル名とバイト内容を完全復元']};
 }
 const data=await out.generateAsync({type:'uint8array',compression:'DEFLATE',compressionOptions:{level:6}});
 if(data.length>LIMIT_EXPANDED)fail('復元ZIPが128MiBを超えます');
 return {data,name:'汉字归档.还原.zip',changed:['復元したファイル: '+map.files.length+' 件','元のパスとバイト内容を復元']};
}
async function hanWrapCode(file,language,level){
 if(file.size>512*1024)fail('漢字コード包装は512KiBまでです');
 const text=await file.text();if(language==='js')jsSafe(text);
 const bytes=new TextEncoder().encode(text),packed=await g.Aegis.process(bytes,file.name,language,level,'');
 const source=new TextDecoder().decode(packed.data);
 if(language==='js'){
  const m=/const k=(\[[^\]]*\]);const c=(\[[\s\S]*?\]);c\.sort\(/.exec(source);
  if(!m)fail('JS包装の形式が変わりました');
  const key=JSON.parse(m[1]),blocks=JSON.parse(m[2]);
  const code=''+
   '(function(){const 密钥='+JSON.stringify(key)+';const 卷宗='+JSON.stringify(blocks)+';'+
   '卷宗.sort((甲,乙)=>甲[0]-乙[0]);let 字节=[];let 位置=0;for(const 条目 of 卷宗){const 密文=atob(条目[1]);'+
   'for(let 序号=0;序号<密文.length;序号++){字节.push(密钥.length?(密文.charCodeAt(序号)^密钥[(位置+序号)%密钥.length]^(((位置+序号)*31)&255)):密文.charCodeAt(序号))}'+
   '位置+=密文.length}const 脚本=new TextDecoder().decode(new Uint8Array(字节));(0,eval)(脚本)})();';
  return {data:new TextEncoder().encode(code),name:file.name.replace(/\.(js|cjs)$/i,'')+'.汉字.js',changed:['漢字識別子を使った可逆JS包装（eval使用）']};
 }
 const swaps={'_ag_b64':'解码库','_ag_k':'密钥','_ag_c':'密卷','_ag_out':'字流','_ag_part':'片段','_ag_b':'字块','_ag_v':'字值','_ag_p':'字位','_ag_code':'代码'};
 const code=source.replace(/_ag_(?:b64|part|code|out|k|c|b|v|p)\b/g,hit=>swaps[hit]);
 return {data:new TextEncoder().encode(code),name:file.name.replace(/\.py$/i,'')+'.汉字.py',changed:['漢字識別子を使った可逆Python包装（exec使用）']};
}

g.AegisArchive={hanProtectArchive,hanRestoreArchive,hanWrapCode,scanArchive,scanIndex,patchGradle,patchAndroidProject,protectSelected,globRegex};
})(globalThis);
