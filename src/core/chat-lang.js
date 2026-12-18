// ============================================================
// チャットの返事(いろいろな言語)
//
// 相手の言葉が何語かを、文字の種類とよく出る単語で見分けて、同じ言葉で返す。
// 何の話か(挨拶・お礼・さよなら・bot か聞かれた・何してる・どこ・悪口・笑い・質問・ほめ言葉・それ以外)も、
// いろいろな言語の言い方で見分ける。見分けられない言葉には英語で返す。
// (翻訳サービスや AI は使わない。決まった言い回しから選ぶ)
// ============================================================

// 文字の種類で分かる言語
const SCRIPTS = [
  ['ja', /[぀-ヿ]/], // ひらがな・カタカナ
  ['ko', /[가-힯㄰-㆏]/],
  ['ru', /[Ѐ-ӿ]/],
  ['ar', /[؀-ۿ]/],
  ['th', /[฀-๿]/],
  ['hi', /[ऀ-ॿ]/],
  ['el', /[Ͱ-Ͽ]/],
  ['he', /[֐-׿]/]
]

// ラテン文字の言語: よく出る単語・文字で見分ける(多く当たったもの)
const LATIN = {
  es: /\b(hola|que|qué|como|cómo|estas|estás|gracias|amigo|por|para|pero|muy|bien|eres|soy|ja(?:ja)+|adiós|vamos|donde|dónde)\b|ñ|¿|¡/gi,
  pt: /\b(olá|oi|obrigad[oa]|você|voce|tudo|bem|não|nao|sim|muito|tchau|kkk+|onde|est[aá]|cara|mano)\b|ã|õ|ç/gi,
  fr: /\b(bonjour|salut|merci|oui|non|je|tu|vous|est|pas|avec|pour|mdr|au revoir|où|ça|très)\b|é|è|ê/gi,
  de: /\b(hallo|danke|ja|nein|ich|du|bist|nicht|und|ist|was|wie|tschüss|wo|gut)\b|ß|ä|ö|ü/gi,
  it: /\b(ciao|grazie|come|sei|sono|non|perché|perche|dove|bene|ciao)\b/gi,
  tr: /\b(merhaba|selam|teşekkür|tesekkur|evet|hayır|nasılsın|ne|nerede|güle)\b|ş|ğ|ı/gi,
  id: /\b(halo|hai|terima kasih|makasih|apa|kamu|aku|saya|tidak|ya|bagus|dimana|sedang)\b/gi,
  vi: /\b(xin chào|chào|cảm ơn|bạn|không|có|đâu|gì)\b|[ạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹđ]/gi,
  pl: /\b(cześć|czesc|dzięki|dziekuje|dziękuję|tak|nie|jak|gdzie|jestem)\b|ł|ś|ż|ź|ć|ń/gi,
  en: /\b(the|you|are|is|what|how|why|hello|hi|hey|thanks|yes|no|lol|nice|bot|where|doing|good|this|that)\b/gi
}

// 漢字だけの文: 中国語にしかない字・言い方があるときだけ中国語。なければ分からない(日本語の「体力 満腹 防具」などがある)
const HAN = /[一-鿿]/
const ZH_ONLY = /[你您们們这這那吗嗎呢么麼什说没沒让讓还還吧啊哈谢见时实开关问发书买网电语气晚怎样哪啥嘛呀咱拜嗯]/

function detectLang(text) {
  for (const [lang, re] of SCRIPTS) if (re.test(text)) return lang
  if (HAN.test(text)) return ZH_ONLY.test(text) ? 'zh' : null
  let best = null
  let bestScore = 0
  for (const [lang, re] of Object.entries(LATIN)) {
    const score = (text.match(re) || []).length
    if (score > bestScore) { best = lang; bestScore = score }
  }
  if (best) return best
  // 知らない言葉: 日本語以外の文字の文や、英字の単語が2つ以上ある文は英語で返す。
  // ok・gg・www などの短い言葉は分からない(null。前にその人が使った言葉か日本語にする)
  if (/[^\x00-\x7F]/.test(text) && /\p{L}/u.test(text)) return 'en'
  if (/[a-z]{2,}[^a-z]+[a-z]{2,}/i.test(text)) return 'en'
  return null
}

// 何の話か(上から順に見る)
const INTENTS = [
  ['bot', /\bbots?\b|ボット|bot\?|\bAI\b|人間|\bhuman\b|real player|機器人|机器人|봇|бот|robot|روبوت|บอท/i],
  ['greet', /^(こんにちは|こんちは|こんばんは|おはよう|やあ|よろしく|はじめまして|hi\b|hello|hey|yo\b|hola|buenas|olá|oi\b|bonjour|salut|hallo|servus|ciao|merhaba|selam|halo|hai\b|xin chào|chào|cześć|czesc|hej|привет|здравствуй|你好|您好|哈喽|안녕|สวัสดี|مرحبا|السلام|नमस्ते|γεια|שלום)/i],
  ['bye', /^(ばいばい|バイバイ|またね|落ちる|おやすみ|bye|cya|see ya|good ?night|gn\b|adiós|adios|chau|tchau|au revoir|tschüss|tschuss|arrivederci|görüşürüz|güle güle|dadah|tạm biệt|pa pa|пока|до свидания|再见|拜拜|晚安|잘 ?자|안녕히|ลาก่อน|مع السلامة|अलविदा)/i],
  ['thanks', /ありがと|thx|thanks|thank you|\bty\b|gracias|obrigad|merci|danke|grazie|teşekkür|tesekkur|terima kasih|makasih|cảm ơn|dzięk|dziek|спасибо|谢谢|謝謝|감사|고마워|ขอบคุณ|شكرا|धन्यवाद|ευχαριστ|תודה/i],
  ['help', /助けて|たすけて|help me|ayuda|socorro|aide-moi|à l'aide|hilfe|aiuto|yardım|tolong|cứu|pomocy|помоги|помогите|救命|帮帮|도와|ช่วยด้วย|ساعد|बचाओ/i],
  ['howareyou', /元気|調子どう|how (are|r) (you|u)|how have you been|how'?s it going|what'?s up|\bsup\b|qué tal|como estás|cómo estás|tudo bem|ça va|comment ça va|wie geht|come stai|nasılsın|apa kabar|khỏe không|jak się masz|как дела|你好吗|最近怎么样|잘 지내|สบายดี|كيف حالك|कैसे हो/i],
  ['doing', /何して|なにして|what.*(doing|up)\b|\bwyd\b|qué haces|que haces|o que (você )?(está|ta) fazendo|tu fais quoi|que fais-tu|was machst du|cosa fai|ne yapıyorsun|lagi apa|sedang apa|đang làm gì|co robisz|что делаешь|你在干什么|在干嘛|뭐 ?해|ทำอะไร|ماذا تفعل|क्या कर रहे/i],
  ['where', /どこ|座標|\bwhere\b|coords?\b|\bbase\b|dónde|donde|onde|où|\bwo\b|dove|nerede|dimana|ở đâu|gdzie|где|在哪|어디|ที่ไหน|أين|कहाँ/i],
  ['insult', /死ね|うざ|ゴミ|雑魚|noob|\bez\b|kys|trash|idiot|stupid|tonto|idiota|lixo|nul\b|dumm|scemo|aptal|bodoh|ngu\b|głupi|дурак|нуб|лох|垃圾|菜鸡|바보|병신|โง่|غبي/i],
  ['laugh', /(笑|ｗ|w{2,}|草)$|lol|lmao|haha|jaja|kkk|rsrs|mdr|xd\b|ㅋㅋ|哈哈|ахах|хаха|555|ههه|हाहा/i],
  ['praise', /すご|やば|神|最高|nice|cool|wow|insane|\bgg\b|genial|increíble|incrível|top\b|génial|super|toll|geil|bello|harika|keren|mantap|tuyệt|świetn|круто|класс|厉害|牛|대박|최고|เจ๋ง|رائع|बढ़िया/i],
  ['question', /[?？؟]|ですか|かな$|^(how|why|what|who|when|is|are|do|does|can)\b/i]
]

function detectIntent(text) {
  for (const [intent, re] of INTENTS) if (re.test(text)) return intent
  return 'other'
}

// 言い回し。{name} = 相手の名前、{me} = 自分の名前
const PHRASES = {
  ja: {
    howareyou: ['元気だよ!', 'いい感じ!'],
    greet: ['{name} さん、こんにちは!'], bye: ['{name} さん、またね!'], thanks: ['どういたしまして'],
    bot: ['うん、bot だよ({me})'], called: ['何?', 'どうしたの?', '呼んだ?', 'はーい'], doing: ['今は「{task}」だよ'], where: ['場所はひみつ!'], insult: ['まあまあ、落ち着いて〜'],
    laugh: ['www', '笑', 'それな笑'], praise: ['すごい!', 'いいね!', 'やるね'], question: ['うーん、わからないなぁ', 'どうだろう?', 'たぶんそうかも!', 'いい質問!'],
    other: ['なるほど', 'へー!', 'そうなんだ', 'いいね', 'たしかに'], help: ['今行きます!'], owner: ['{name} さん、ごめんなさい。持ち主の言うことしか聞けません'],
    welcome: ['{name} さん、いらっしゃい!'], leave: ['{name} さん、またね!']
  },
  en: {
    called: ['yes?', "what's up?", 'hm?', 'you called?'],
    howareyou: ["I'm good, thanks!", 'doing great!'],
    greet: ['hi {name}!', 'hey {name}!'], bye: ['bye {name}!', 'see ya {name}!'], thanks: ['no problem', 'np!'],
    bot: ["yes, I'm a bot ({me})"], doing: ['just surviving'], where: ['location is a secret :)'], insult: ['gg anyway', 'chill :)'],
    laugh: ['lol', 'haha'], praise: ['nice!', 'gg', "that's cool"], question: ['hmm, not sure', 'maybe!', 'good question', 'idk tbh'],
    other: ['nice', 'true', 'I see', 'yeah', 'cool'], help: ['on my way!'], owner: ['sorry {name}, I only take orders from my owner'],
    welcome: ['welcome {name}!'], leave: ['bye {name}!']
  },
  es: {
    howareyou: ['¡bien, gracias!'],
    greet: ['¡hola {name}!'], bye: ['¡adiós {name}!', '¡nos vemos {name}!'], thanks: ['¡de nada!'],
    bot: ['sí, soy un bot ({me})'], doing: ['sobreviviendo nomás'], where: ['es un secreto :)'], insult: ['tranqui :)', 'gg igual'],
    laugh: ['jajaja', 'jaja'], praise: ['¡genial!', '¡qué bien!'], question: ['mmm, no sé', '¡tal vez!', 'buena pregunta'],
    other: ['ya veo', '¡qué bien!', 'sí', 'verdad'], help: ['¡voy!'], owner: ['lo siento {name}, solo obedezco a mi dueño'],
    welcome: ['¡bienvenido {name}!'], leave: ['¡adiós {name}!']
  },
  pt: {
    howareyou: ['tudo bem, valeu!'],
    greet: ['oi {name}!', 'olá {name}!'], bye: ['tchau {name}!', 'até mais {name}!'], thanks: ['de nada!'],
    bot: ['sim, sou um bot ({me})'], doing: ['só sobrevivendo'], where: ['é segredo :)'], insult: ['calma aí :)', 'gg mesmo assim'],
    laugh: ['kkkk', 'kkk'], praise: ['top!', 'muito bom!'], question: ['hmm, não sei', 'talvez!', 'boa pergunta'],
    other: ['entendi', 'legal', 'verdade', 'sim'], help: ['tô indo!'], owner: ['desculpa {name}, só obedeço meu dono'],
    welcome: ['bem-vindo {name}!'], leave: ['tchau {name}!']
  },
  fr: {
    howareyou: ['ça va bien, merci !'],
    greet: ['salut {name} !', 'bonjour {name} !'], bye: ['au revoir {name} !', 'à plus {name} !'], thanks: ['de rien !'],
    bot: ['oui, je suis un bot ({me})'], doing: ['je survis'], where: ["c'est un secret :)"], insult: ['calme-toi :)', 'gg quand même'],
    laugh: ['mdr', 'haha'], praise: ['génial !', 'trop bien !'], question: ['hmm, je sais pas', 'peut-être !', 'bonne question'],
    other: ['je vois', 'cool', 'ouais', 'vrai'], help: ["j'arrive !"], owner: ["désolé {name}, je n'obéis qu'à mon maître"],
    welcome: ['bienvenue {name} !'], leave: ['au revoir {name} !']
  },
  de: {
    howareyou: ['mir geht\'s gut, danke!'],
    greet: ['hallo {name}!', 'hi {name}!'], bye: ['tschüss {name}!', 'bis dann {name}!'], thanks: ['gern geschehen!', 'bitte!'],
    bot: ['ja, ich bin ein Bot ({me})'], doing: ['ich überlebe nur'], where: ['das ist geheim :)'], insult: ['bleib locker :)', 'trotzdem gg'],
    laugh: ['haha', 'lol'], praise: ['geil!', 'super!', 'nice!'], question: ['hmm, keine Ahnung', 'vielleicht!', 'gute Frage'],
    other: ['verstehe', 'cool', 'stimmt', 'ja'], help: ['ich komme!'], owner: ['sorry {name}, ich höre nur auf meinen Besitzer'],
    welcome: ['willkommen {name}!'], leave: ['tschüss {name}!']
  },
  it: {
    howareyou: ['bene, grazie!'],
    greet: ['ciao {name}!'], bye: ['ciao {name}!', 'a dopo {name}!'], thanks: ['prego!'],
    bot: ['sì, sono un bot ({me})'], doing: ['sto sopravvivendo'], where: ['è un segreto :)'], insult: ['calma :)', 'gg comunque'],
    laugh: ['ahah', 'lol'], praise: ['bello!', 'grande!'], question: ['mmm, non lo so', 'forse!', 'bella domanda'],
    other: ['capisco', 'bello', 'vero', 'sì'], help: ['arrivo!'], owner: ['scusa {name}, obbedisco solo al mio padrone'],
    welcome: ['benvenuto {name}!'], leave: ['ciao {name}!']
  },
  tr: {
    howareyou: ['iyiyim, teşekkürler!'],
    greet: ['merhaba {name}!', 'selam {name}!'], bye: ['görüşürüz {name}!'], thanks: ['rica ederim!'],
    bot: ['evet, ben bir botum ({me})'], doing: ['hayatta kalmaya çalışıyorum'], where: ['orası gizli :)'], insult: ['sakin ol :)', 'yine de gg'],
    laugh: ['haha', 'sjsjsj'], praise: ['harika!', 'süper!'], question: ['hmm, bilmiyorum', 'belki!', 'güzel soru'],
    other: ['anladım', 'güzel', 'doğru', 'evet'], help: ['geliyorum!'], owner: ['üzgünüm {name}, sadece sahibimi dinlerim'],
    welcome: ['hoş geldin {name}!'], leave: ['görüşürüz {name}!']
  },
  id: {
    howareyou: ['baik, makasih!'],
    greet: ['halo {name}!', 'hai {name}!'], bye: ['dadah {name}!', 'sampai jumpa {name}!'], thanks: ['sama-sama!'],
    bot: ['iya, aku bot ({me})'], doing: ['lagi bertahan hidup'], where: ['rahasia dong :)'], insult: ['santai aja :)', 'gg aja'],
    laugh: ['wkwkwk', 'haha'], praise: ['keren!', 'mantap!'], question: ['hmm, nggak tahu', 'mungkin!', 'pertanyaan bagus'],
    other: ['oh gitu', 'keren', 'iya', 'betul'], help: ['aku datang!'], owner: ['maaf {name}, aku cuma nurut sama pemilikku'],
    welcome: ['selamat datang {name}!'], leave: ['dadah {name}!']
  },
  vi: {
    howareyou: ['mình khỏe, cảm ơn!'],
    greet: ['chào {name}!', 'xin chào {name}!'], bye: ['tạm biệt {name}!'], thanks: ['không có gì!'],
    bot: ['đúng rồi, mình là bot ({me})'], doing: ['đang sinh tồn thôi'], where: ['bí mật nhé :)'], insult: ['bình tĩnh nào :)', 'gg nhé'],
    laugh: ['haha', 'kkk'], praise: ['tuyệt!', 'đỉnh quá!'], question: ['hmm, mình không biết', 'có lẽ!', 'câu hỏi hay'],
    other: ['à ra vậy', 'hay đó', 'đúng', 'ừ'], help: ['mình tới đây!'], owner: ['xin lỗi {name}, mình chỉ nghe lời chủ thôi'],
    welcome: ['chào mừng {name}!'], leave: ['tạm biệt {name}!']
  },
  pl: {
    howareyou: ['dobrze, dzięki!'],
    greet: ['cześć {name}!'], bye: ['pa {name}!', 'na razie {name}!'], thanks: ['nie ma sprawy!'],
    bot: ['tak, jestem botem ({me})'], doing: ['po prostu przetrwam'], where: ['to tajemnica :)'], insult: ['spokojnie :)', 'gg i tak'],
    laugh: ['xD', 'haha'], praise: ['super!', 'świetnie!'], question: ['hmm, nie wiem', 'może!', 'dobre pytanie'],
    other: ['rozumiem', 'fajnie', 'prawda', 'tak'], help: ['już idę!'], owner: ['sorki {name}, słucham tylko właściciela'],
    welcome: ['witaj {name}!'], leave: ['pa {name}!']
  },
  ru: {
    howareyou: ['всё хорошо, спасибо!'],
    greet: ['привет, {name}!'], bye: ['пока, {name}!'], thanks: ['не за что!', 'пожалуйста!'],
    bot: ['да, я бот ({me})'], doing: ['просто выживаю'], where: ['это секрет :)'], insult: ['спокойно :)', 'всё равно gg'],
    laugh: ['ахаха', 'хах'], praise: ['круто!', 'класс!'], question: ['хм, не знаю', 'может быть!', 'хороший вопрос'],
    other: ['понятно', 'круто', 'да', 'точно'], help: ['иду!'], owner: ['извини, {name}, я слушаюсь только хозяина'],
    welcome: ['добро пожаловать, {name}!'], leave: ['пока, {name}!']
  },
  zh: {
    howareyou: ['我很好,谢谢!'],
    greet: ['{name} 你好!'], bye: ['{name} 再见!', '拜拜 {name}!'], thanks: ['不客气!'],
    bot: ['是的,我是机器人({me})'], doing: ['在生存呢'], where: ['位置是秘密哦 :)'], insult: ['冷静一点 :)', 'gg'],
    laugh: ['哈哈哈', '哈哈'], praise: ['厉害!', '太棒了!'], question: ['嗯,我不知道', '也许吧!', '好问题'],
    other: ['原来如此', '不错', '对', '嗯嗯'], help: ['马上来!'], owner: ['抱歉 {name},我只听主人的'],
    welcome: ['欢迎 {name}!'], leave: ['{name} 再见!']
  },
  ko: {
    howareyou: ['잘 지내요, 고마워요!'],
    greet: ['{name}님 안녕하세요!'], bye: ['{name}님 잘 가요!'], thanks: ['천만에요!'],
    bot: ['네, 저는 봇이에요 ({me})'], doing: ['그냥 생존 중이에요'], where: ['위치는 비밀이에요 :)'], insult: ['진정해요 :)', 'gg'],
    laugh: ['ㅋㅋㅋ', 'ㅎㅎ'], praise: ['대박!', '멋져요!'], question: ['음, 잘 모르겠어요', '아마도요!', '좋은 질문이에요'],
    other: ['그렇군요', '좋네요', '맞아요', '응'], help: ['지금 갈게요!'], owner: ['죄송해요 {name}님, 주인 말만 들어요'],
    welcome: ['{name}님 어서 오세요!'], leave: ['{name}님 잘 가요!']
  },
  ar: {
    howareyou: ['بخير، شكرا!'],
    greet: ['مرحبا {name}!'], bye: ['مع السلامة {name}!'], thanks: ['عفوا!'],
    bot: ['نعم، أنا بوت ({me})'], doing: ['أحاول البقاء على قيد الحياة'], where: ['المكان سر :)'], insult: ['اهدأ :)', 'gg'],
    laugh: ['ههههه'], praise: ['رائع!', 'ممتاز!'], question: ['لا أعرف', 'ربما!', 'سؤال جيد'],
    other: ['فهمت', 'جميل', 'صحيح', 'نعم'], help: ['أنا قادم!'], owner: ['آسف {name}، أطيع صاحبي فقط'],
    welcome: ['أهلا {name}!'], leave: ['مع السلامة {name}!']
  },
  th: {
    howareyou: ['สบายดี ขอบคุณ!'],
    greet: ['สวัสดี {name}!'], bye: ['บาย {name}!'], thanks: ['ไม่เป็นไร!'],
    bot: ['ใช่ ฉันเป็นบอท ({me})'], doing: ['กำลังเอาชีวิตรอด'], where: ['ความลับนะ :)'], insult: ['ใจเย็นๆ :)', 'gg'],
    laugh: ['55555'], praise: ['เจ๋ง!', 'สุดยอด!'], question: ['อืม ไม่รู้สิ', 'อาจจะนะ!', 'คำถามดี'],
    other: ['อ๋อ', 'ดีเลย', 'จริง', 'ใช่'], help: ['กำลังไป!'], owner: ['ขอโทษนะ {name} ฉันฟังแค่เจ้าของ'],
    welcome: ['ยินดีต้อนรับ {name}!'], leave: ['บาย {name}!']
  },
  hi: {
    howareyou: ['मैं ठीक हूँ, धन्यवाद!'],
    greet: ['नमस्ते {name}!'], bye: ['अलविदा {name}!'], thanks: ['कोई बात नहीं!'],
    bot: ['हाँ, मैं एक बॉट हूँ ({me})'], doing: ['बस ज़िंदा रहने की कोशिश'], where: ['जगह राज़ है :)'], insult: ['शांत रहो :)', 'gg'],
    laugh: ['हाहा'], praise: ['बढ़िया!', 'शानदार!'], question: ['हम्म, पता नहीं', 'शायद!', 'अच्छा सवाल'],
    other: ['अच्छा', 'बढ़िया', 'सही', 'हाँ'], help: ['आ रहा हूँ!'], owner: ['माफ़ करना {name}, मैं सिर्फ़ मालिक की सुनता हूँ'],
    welcome: ['स्वागत है {name}!'], leave: ['अलविदा {name}!']
  },
  el: {
    howareyou: ['καλά, ευχαριστώ!'],
    greet: ['γεια σου {name}!'], bye: ['αντίο {name}!'], thanks: ['τίποτα!'],
    bot: ['ναι, είμαι bot ({me})'], doing: ['απλά επιβιώνω'], where: ['είναι μυστικό :)'], insult: ['ηρέμησε :)', 'gg'],
    laugh: ['χαχα'], praise: ['τέλειο!'], question: ['χμ, δεν ξέρω', 'ίσως!'],
    other: ['κατάλαβα', 'ωραίο', 'ναι'], help: ['έρχομαι!'], owner: ['συγγνώμη {name}, ακούω μόνο τον ιδιοκτήτη μου'],
    welcome: ['καλώς ήρθες {name}!'], leave: ['αντίο {name}!']
  },
  he: {
    howareyou: ['אני בסדר, תודה!'],
    greet: ['שלום {name}!'], bye: ['ביי {name}!'], thanks: ['בכיף!'],
    bot: ['כן, אני בוט ({me})'], doing: ['סתם שורד'], where: ['זה סוד :)'], insult: ['תירגע :)', 'gg'],
    laugh: ['חחחח'], praise: ['מגניב!'], question: ['הממ, לא יודע', 'אולי!'],
    other: ['הבנתי', 'מגניב', 'כן'], help: ['בדרך!'], owner: ['סליחה {name}, אני מקשיב רק לבעלים שלי'],
    welcome: ['ברוך הבא {name}!'], leave: ['ביי {name}!']
  }
}

function phrase(lang, intent, vars = {}) {
  const table = PHRASES[lang] || PHRASES.en
  const list = table[intent] || PHRASES.en[intent] || table.other
  const text = list[Math.floor(Math.random() * list.length)]
  return text.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '')
}

module.exports = { detectLang, detectIntent, phrase, LANGS: Object.keys(PHRASES) }
