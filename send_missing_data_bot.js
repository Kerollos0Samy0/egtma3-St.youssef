/**
 * بوت استكمال البيانات الناقصة عبر واتساب
 * كنيسة السيدة العذراء مريم - اجتماع يوسف الصديق للشباب
 * يفحص بيانات كل عضو ويبعتله رسالة مخصصة بالبيانات الناقصة + رابط الاستكمال المباشر
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const puppeteer = require('puppeteer-core');

const DB_FILE = path.join(__dirname, 'attendance_db.json');
const REPORT_FILE = path.join(__dirname, 'whatsapp_missing_report.json');
const SESSION_DIR = path.join(__dirname, 'whatsapp_session');
const BASE_URL = 'https://st-yooussef.vercel.app';
const FIRESTORE_MEMBERS_URL = 'https://firestore.googleapis.com/v1/projects/st-youssef/databases/(default)/documents/app_config/members_data';

function getBrowserPath() {
  const possiblePaths = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ];
  for (const p of possiblePaths) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function formatPhone(phone) {
  if (!phone) return null;
  let clean = phone.toString().replace(/[^0-9]/g, '');
  if (clean.startsWith('20')) return clean;
  if (clean.startsWith('01')) return '20' + clean.substring(1);
  if (clean.length === 10 && clean.startsWith('1')) return '20' + clean;
  return clean.length >= 10 ? clean : null;
}

function getFirstName(fullName) {
  if (!fullName) return '';
  const parts = fullName.trim().split(/\s+/);
  let first = parts[0].replace(/[()[\]{}0-9.,_-]/g, '').trim();
  if (!first && parts.length > 1) first = parts[1].replace(/[()[\]{}0-9.,_-]/g, '').trim();
  return first || fullName.trim();
}

function getMissingFields(m) {
  const missing = [];
  if (!m.birthDateIso) missing.push('📅 تاريخ الميلاد بالكامل');
  if (!m.father || !m.father.trim()) missing.push('✝️ اسم أب الاعتراف');
  if (!m.college || !m.college.trim()) missing.push('🎓 الكلية / التخصص أو الوظيفة');
  if (!m.areaGroup || m.areaGroup === 'غير محدد') missing.push('📍 المنطقة السكنية والشارع');
  if (!m.lat || !m.lng) missing.push('🗺️ تحديد موقع المنزل على الخريطة (GPS)');
  return missing;
}

function buildMissingDataMessage(member, missingList) {
  const firstName = getFirstName(member.name);
  const completeUrl = `${BASE_URL}/complete?id=${member.id}`;
  const bullets = missingList.map(item => `• ${item}`).join('\n');

  return `سلام ونعمة يا ${firstName} 🤍✨
يا رب تكون بأحسن حال دايماً 🙏

في بيانات بسيطة ناقصة في ملفك داخل *اجتماع يوسف الصديق للشباب* عشان نقدر نتابعك ونطمن عليك دايماً:
${bullets}

تقدر تكملها في أقل من دقيقة من الرابط المخصص ليك (اسمك متسجل تلقائياً):
👉 ${completeUrl}

شكراً لتعاونك يا ${firstName}، ومستنيينك تنورنا في الاجتماع دايماً ❤️🙏`;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => {
    rl.question(question, answer => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

function parseFirestoreVal(v) {
  if (!v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(parseFirestoreVal);
  if ('mapValue' in v) {
    const obj = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) obj[k] = parseFirestoreVal(val);
    return obj;
  }
  return null;
}

async function loadMembers() {
  try {
    const res = await fetch(FIRESTORE_MEMBERS_URL);
    if (res.ok) {
      const json = await res.json();
      const parsed = parseFirestoreVal({ mapValue: { fields: json.fields } });
      if (parsed && Array.isArray(parsed.members) && parsed.members.length > 0) {
        console.log(`✓ تم سحب أحدث بيانات الأعضاء من Firestore (${parsed.members.length} عضو)`);
        return parsed.members;
      }
    }
  } catch (e) {}
  const db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  console.log(`✓ تم تحميل البيانات من attendance_db.json (${db.members.length} عضو)`);
  return db.members || [];
}

function loadReport() {
  if (fs.existsSync(REPORT_FILE)) {
    try { return JSON.parse(fs.readFileSync(REPORT_FILE, 'utf8')); } catch (e) {}
  }
  return { sent: {}, failed: {}, lastUpdated: new Date().toISOString() };
}

function saveReport(report) {
  report.lastUpdated = new Date().toISOString();
  fs.writeFileSync(REPORT_FILE, JSON.stringify(report, null, 2), 'utf8');
}

async function sendMessageToContact(page, member, messageText, report, isTest = false) {
  const phoneFormatted = formatPhone(member.phone);
  if (!phoneFormatted) {
    console.log(`   ⚠️ تم التخطي: لا يوجد رقم هاتف صالح.`);
    return false;
  }

  try {
    const chatUrl = `https://web.whatsapp.com/send?phone=${phoneFormatted}&text=${encodeURIComponent(messageText)}`;
    await page.goto(chatUrl, { waitUntil: 'networkidle2', timeout: 45000 });
    await sleep(2500);

    const invalidAlert = await page.$('div[data-animate-modal-body="true"], [data-testid="popup-contents"]');
    if (invalidAlert) {
      const alertText = await page.evaluate(el => el.innerText, invalidAlert);
      if (alertText.includes('invalid') || alertText.includes('غير صحيح') || alertText.includes('غير مسجل')) {
        console.log(`   ❌ الرقم غير مسجل في واتساب: ${phoneFormatted}`);
        if (!isTest) {
          report.failed[member.id] = { reason: 'Number not on WhatsApp', date: new Date().toISOString() };
          saveReport(report);
        }
        const okBtn = await page.$('button[data-testid="popup-controls-ok"], button');
        if (okBtn) await okBtn.click();
        await sleep(1500);
        return false;
      }
    }

    await page.waitForSelector('footer div[contenteditable="true"]', { timeout: 20000 });
    await sleep(1200);
    await page.focus('footer div[contenteditable="true"]');
    await sleep(300);
    await page.keyboard.press('End');
    await page.keyboard.press('Space');
    await page.keyboard.press('Backspace');
    await sleep(500);

    const sent = await page.evaluate(() => {
      const sendBtn = document.querySelector('footer span[data-icon="send"]') ||
                      document.querySelector('footer span[data-testid="send"]') ||
                      document.querySelector('footer button[aria-label="إرسال"]') ||
                      document.querySelector('footer button[aria-label="Send"]') ||
                      document.querySelector('footer [data-icon="send"]') ||
                      document.querySelector('footer button[data-tab="11"]');
      if (sendBtn) {
        (sendBtn.closest('button, div[role="button"]') || sendBtn).click();
        return true;
      }
      return false;
    });

    if (!sent) {
      await page.keyboard.press('Enter');
      await sleep(600);
    }

    console.log(`   ✅ تم الإرسال بنجاح إلى: ${member.name} (${phoneFormatted})`);
    if (!isTest) {
      report.sent[member.id] = { name: member.name, phone: phoneFormatted, date: new Date().toISOString() };
      delete report.failed[member.id];
      saveReport(report);
    }
    return true;
  } catch (err) {
    console.log(`   ❌ خطأ أثناء الإرسال لـ ${member.name}: ${err.message}`);
    if (!isTest) {
      report.failed[member.id] = { reason: err.message, date: new Date().toISOString() };
      saveReport(report);
    }
    return false;
  }
}

async function main() {
  console.log('\n=============================================================');
  console.log('   📋 بوت استكمال البيانات الناقصة عبر واتساب');
  console.log('   كنيسة السيدة العذراء مريم - اجتماع يوسف الصديق للشباب');
  console.log('=============================================================\n');

  const browserPath = getBrowserPath();
  if (!browserPath) {
    console.error('❌ لم يتم العثور على Google Chrome أو Microsoft Edge.');
    return;
  }

  const members = await loadMembers();
  const report = loadReport();

  const targets = members
    .map(m => ({ member: m, missing: getMissingFields(m) }))
    .filter(x => x.member.phone && x.missing.length > 0 && !report.sent[x.member.id]);

  console.log(`✓ إجمالي المستهدفين (عندهم رقم وبياناتهم ناقصة ولم يُرسل لهم بعد): ${targets.length} عضو`);
  console.log(`✓ تم الإرسال سابقاً في التقرير: ${Object.keys(report.sent).length} عضو\n`);

  if (targets.length === 0) {
    console.log('🎉 كل الأعضاء اللي عندهم أرقام بياناتهم مكتملة أو تم إرسال الرسالة ليهم بالفعل!');
    return;
  }

  const args = process.argv.slice(2);
  const testFlagIdx = args.indexOf('--test');
  let choice = '';
  let testPhone = '';

  if (testFlagIdx !== -1 && args[testFlagIdx + 1]) {
    choice = '1';
    testPhone = args[testFlagIdx + 1];
  } else {
    console.log('اختر وضع التشغيل:');
    console.log('1. إرسال رسالة تجربة لرقمك الأول (للمعاينة)');
    console.log('2. بدء الإرسال الفعلي لكل الأعضاء المستهدفين');
    console.log('0. خروج');

    choice = await ask('\nاختيارك [1/2/0]: ');
    if (choice === '0' || !choice) return;

    if (choice === '1') {
      testPhone = await ask('اكتب رقم الواتساب للتجربة (مثال 01200093605): ');
      if (!testPhone) return;
    }
  }

  console.log('\n⏳ جاري فتح واتساب ويب...');
  const browser = await puppeteer.launch({
    executablePath: browserPath,
    headless: false,
    userDataDir: SESSION_DIR,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--start-maximized'],
    defaultViewport: null
  });

  const page = await browser.newPage();
  await page.goto('https://web.whatsapp.com', { waitUntil: 'networkidle2', timeout: 60000 });
  console.log('📱 لو طلب منك مسح QR Code امسحه بموبايلك، وبعدها انتظر تحميل الشاتات...');
  await page.waitForSelector('div[aria-label="قائمة الدردشات"], div[aria-label="Chat list"], #pane-side', { timeout: 120000 });
  console.log('✅ تم تسجيل الدخول بنجاح في واتساب ويب!\n');

  if (choice === '1') {
    const sample = targets[0];
    const testMember = { ...sample.member, phone: testPhone };
    const msg = buildMissingDataMessage(testMember, sample.missing);
    console.log('معاينة الرسالة:\n' + msg + '\n');
    await sendMessageToContact(page, testMember, msg, report, true);
    console.log('\n✅ انتهت التجربة! تقدر تشغّل البوت تاني وتختار (2) للإرسال الكلي.');
  } else if (choice === '2') {
    for (let i = 0; i < targets.length; i++) {
      const { member, missing } = targets[i];
      console.log(`\n[${i + 1}/${targets.length}] إرسال إلى: ${member.name} (ناقص: ${missing.length})`);
      const msg = buildMissingDataMessage(member, missing);
      await sendMessageToContact(page, member, msg, report, false);
      if (i < targets.length - 1) {
        const delayMs = 12000 + Math.floor(Math.random() * 10000);
        console.log(`   ⏱️ انتظار ${Math.round(delayMs / 1000)} ثانية لتجنب الحظر...`);
        await sleep(delayMs);
      }
    }
    console.log('\n🎉 تم الانتهاء من الإرسال للجميع! التقرير محفوظ في whatsapp_missing_report.json');
  }

  await browser.close();
}

main().catch(console.error);
