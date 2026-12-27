// Arabic and English interface text. Engineering symbols and units stay in Latin script in both languages.
const TEXT = {
  "doc.title": ["رِصد | ذكاء التآكل", "RASD | Corrosion Intelligence"],
  "brand.name": ["رِصد", "RASD"],
  "brand.tagline": ["ذكاء التآكل • سلطنة عُمان", "Corrosion Intelligence • Oman"],
  "lang.switch": ["Switch to English", "التبديل إلى العربية"],
  "skip": ["انتقل إلى شجرة الأصول", "Skip to the asset tree"],
  "close": ["إغلاق", "Close"],

  "nav.label": ["لوحات التحكم", "Control panels"],
  "nav.assets": ["الأصول", "Assets"],
  "nav.field": ["فحص ميداني", "Inspect"],
  "nav.climate": ["المناخ", "Climate"],
  "nav.finance": ["المخاطر", "Risk"],
  "nav.data": ["البيانات", "Data"],

  "net.checking": ["جارٍ التحقق من الاتصال…", "Checking the connection…"],
  "net.guest": ["متصل • معاينة تجريبية", "Online • demo preview"],
  "net.synced": ["متصل بالسحابة ومزامن", "Connected to the cloud and synced"],
  "net.syncing": ["جارٍ المزامنة مع السحابة…", "Syncing with the cloud…"],
  "net.failed.sync": ["تعذّرت المزامنة مع السحابة", "Cloud sync failed"],
  "net.failed.setup": ["قاعدة البيانات السحابية غير مهيأة", "The cloud database is not set up"],
  "net.offline": ["وضع الميدان بدون إنترنت", "Field mode without internet"],
  "net.preparing": ["جارٍ حفظ التطبيق للعمل دون إنترنت…", "Saving the app for offline use…"],
  "net.ready": ["جاهز للعمل دون إنترنت", "Ready to work offline"],
  "net.failed": ["تعذّر تجهيز العمل دون إنترنت", "Offline use could not be prepared"],
  "net.dataFrom": ["بيانات المناخ المحفوظة: {time}", "Saved climate data: {time}"],
  "net.waiting": ["قراءات بانتظار المزامنة: {count}", "Readings waiting to sync: {count}"],
  "net.localOnly": ["قراءات على هذا الجهاز فقط: {count}", "Readings on this device only: {count}"],
  "net.install": ["تثبيت التطبيق", "Install app"],
  "net.update": ["تحديث الإصدار", "Update"],

  "field.title": ["فحص ميداني جديد", "New field inspection"],
  "field.asset": ["الأصل", "Asset"],
  "field.course": ["الحلقة (1 أسفل الخزان)", "Course (1 is the bottom)"],
  "field.cml": ["نقطة القياس CML", "CML"],
  "field.thickness": ["قراءة السماكة (مم)", "UT reading (mm)"],
  "field.method": ["نوع الفحص", "Inspection type"],
  "field.date": ["تاريخ الفحص", "Inspection date"],
  "field.cui": ["رطوبة تحت العزل (CUI)", "Moisture under insulation (CUI)"],
  "field.save": ["حفظ القراءة", "Save the reading"],
  "field.new": ["سجّل قراءة جديدة", "Record a new reading"],
  "field.method.UT": ["قياس نقطي UT", "UT spot"],
  "field.method.UT scan": ["مسح UT", "UT scan"],
  "field.method.PAUT": ["مصفوفة طورية PAUT", "Phased array PAUT"],
  "field.method.IR + UT": ["حراري + UT", "Infrared + UT"],
  "field.current": ["القراءة المسجّلة", "Reading on record"],
  "field.after": ["الحالة بعد الحفظ", "Status after saving"],
  "field.thicker": ["أسمك من القراءة المسجّلة ({value} مم). أعد القياس للتأكد.", "Thicker than the reading on record ({value} mm). Measure again to confirm."],
  "field.older": ["توجد قراءة أحدث لهذا الموضع بتاريخ {date}، وستبقى هي المعتمدة.", "A newer reading of this spot, dated {date}, will still govern."],
  "field.badThickness": ["أدخل سماكة أكبر من صفر ولا تتجاوز {max} مم.", "Enter a thickness above zero and at most {max} mm."],
  "field.badDate": ["اختر تاريخاً من بداية {year} حتى اليوم.", "Choose a date from the start of {year} to today."],
  "field.saved": ["حُفظت على الجهاز: {tag}، {point}، {value} مم.", "Saved on the device: {tag}, {point}, {value} mm."],
  "field.savedOlder": ["حُفظت على الجهاز: {tag}، {point}، {value} مم. توجد قراءة أحدث لهذا الموضع، وهي المعتمدة في الحسابات.", "Saved on the device: {tag}, {point}, {value} mm. A newer reading of this spot governs the calculations."],
  "field.notSaved": ["لم تُحفظ القراءة: المتصفح يمنع التخزين أو أن المساحة ممتلئة. دوّنها قبل المغادرة.", "The reading was not saved: storage is blocked or full. Write it down before you leave."],
  "field.queue": ["القراءات المسجّلة", "Recorded readings"],
  "field.empty": ["لا توجد قراءات بعد.", "No readings yet."],
  "field.waiting": ["بانتظار المزامنة", "Waiting to sync"],
  "field.local": ["على الجهاز", "On the device"],
  "field.synced": ["تمت المزامنة", "Synced"],
  "field.export": ["تصدير CSV", "Export CSV"],
  "field.sync": ["مزامنة الآن", "Sync now"],
  "field.delete": ["حذف قراءة {tag}، {point}", "Delete the reading of {tag}, {point}"],
  "field.confirmDeleteSynced": ["حذف قراءة {tag}، {point}، من هذا الجهاز؟ ستبقى نسختها في السحابة.", "Delete the reading of {tag}, {point}, from this device? Its copy in the cloud stays."],
  "field.confirmDelete": ["حذف قراءة {tag}، {point}، من هذا الجهاز؟ لا يمكن التراجع.", "Delete the reading of {tag}, {point}, from this device? This cannot be undone."],
  "field.guest": ["القراءات على هذا الجهاز فقط. سجّل الدخول لتُرفع إلى حسابك، أو صدّرها CSV.", "Readings exist on this device only. Sign in to upload them to your account, or export them as CSV."],
  "field.autoSync": ["تُرفع القراءات إلى حسابك تلقائياً عند عودة الاتصال.", "Readings are uploaded to your account automatically when the connection returns."],

  "auth.title": ["حساب رِصد", "RASD account"],
  "auth.intro": ["ارفع فحوصاتك إلى مساحة خاصة بحسابك.", "Upload your inspections to a space private to your account."],
  "auth.mode": ["نوع الدخول", "Access type"],
  "auth.signIn": ["تسجيل الدخول", "Sign in"],
  "auth.signUp": ["إنشاء حساب", "Create account"],
  "auth.signOut": ["تسجيل الخروج", "Sign out"],
  "auth.email": ["البريد الإلكتروني", "Email"],
  "auth.password": ["كلمة المرور", "Password"],
  "auth.guest": ["متابعة كضيف تجريبي", "Continue as demo guest"],
  "auth.guestHint": ["يعمل الضيف على بيانات تجريبية، وتبقى قراءاته على هذا الجهاز.", "A guest works on demo data, and the readings stay on this device."],
  "auth.claim": ["قراءات ضيف محفوظة على هذا الجهاز: {count}. ستُرفع إلى الحساب الذي تدخل به.", "Guest readings saved on this device: {count}. They will be uploaded to the account you sign in with."],
  "auth.busy": ["جارٍ التحقق…", "Checking…"],
  "auth.checkEmail": ["أرسلنا رابط التأكيد إلى {email}. افتحه ثم سجّل الدخول. إن كان لديك حساب بهذا البريد فسجّل الدخول مباشرة.", "We sent a confirmation link to {email}. Open it, then sign in. If you already have an account with this email, sign in directly."],
  "auth.linkFailed": ["لم يكتمل الدخول من الرابط. إن كنت قد أكدت بريدك فسجّل الدخول بكلمة المرور.", "The link did not sign you in. If you have confirmed your email, sign in with your password."],
  "auth.account": ["الحساب", "Account"],
  "auth.cloud": ["السحابة", "Cloud"],
  "auth.waiting": ["قراءات بانتظار الرفع", "Readings waiting to upload"],
  "auth.confirmSignOut": ["لم تُرفع بعد {count} من قراءاتك. ستبقى على هذا الجهاز وتُرفع عند دخولك مجدداً. تسجيل الخروج؟", "Readings not uploaded yet: {count}. They stay on this device and are uploaded when you sign in again. Sign out?"],
  "auth.error.empty": ["أدخل بريداً صحيحاً وكلمة المرور.", "Enter a valid email and the password."],
  "auth.error.short": ["اختر كلمة مرور من 8 أحرف على الأقل.", "Choose a password of at least 8 characters."],
  "auth.error.credentials": ["البريد أو كلمة المرور غير صحيحة.", "The email or password is incorrect."],
  "auth.error.unconfirmed": ["لم يُؤكَّد البريد بعد. افتح الرابط المرسل إليك.", "The email is not confirmed yet. Open the link we sent you."],
  "auth.error.exists": ["يوجد حساب بهذا البريد. سجّل الدخول.", "An account with this email exists. Sign in."],
  "auth.error.weak": ["كلمة المرور ضعيفة. اختر كلمة أطول وأصعب تخميناً.", "The password is too weak. Choose one that is longer and harder to guess."],
  "auth.error.email": ["البريد الإلكتروني غير مقبول.", "The email address was not accepted."],
  "auth.error.closed": ["إنشاء الحسابات متوقف حالياً.", "New accounts are currently closed."],
  "auth.error.rate": ["محاولات كثيرة. انتظر قليلاً ثم أعد المحاولة.", "Too many attempts. Wait a little, then try again."],
  "auth.error.network": ["تعذّر الوصول إلى السحابة. تحقق من الاتصال، أو تابع كضيف.", "The cloud could not be reached. Check the connection, or continue as a guest."],
  "auth.error.other": ["تعذّر إتمام الطلب. أعد المحاولة بعد قليل.", "The request could not be completed. Try again shortly."],

  "kpi.label": ["مؤشرات المنشأة", "Plant indicators"],
  "kpi.critical": ["حرج", "Critical"],
  "kpi.watch": ["مراقبة", "Watch"],
  "kpi.healthy": ["آمن", "Safe"],
  "kpi.rul": ["أقصر عمر متبقٍ", "Shortest RUL"],
  "kpi.alerts": ["تنبيهات مناخية", "Climate alerts"],
  "kpi.updated": ["آخر تحديث", "Updated"],
  "kpi.stale": ["بيانات متأخرة", "Data delayed"],
  "kpi.noData": ["غير متاح", "Unavailable"],

  "region.jump": ["انتقال سريع للمناطق", "Jump to a region"],
  "region.oman": ["نظرة شاملة على عُمان", "Oman overview"],
  "region.twin": ["التوأم الرقمي", "Digital twin"],
  "map.label": ["خريطة ثلاثية الأبعاد للمنشأة", "3D plant map"],
  "map.tools": ["أدوات الخريطة", "Map tools"],
  "map.zoomIn": ["تكبير", "Zoom in"],
  "map.zoomOut": ["تصغير", "Zoom out"],
  "map.north": ["توجيه نحو الشمال", "Face north"],
  "map.home": ["العودة إلى التوأم الرقمي", "Return to the digital twin"],
  "map.satellite": ["الخريطة الفضائية", "Satellite map"],
  "map.dark": ["الخريطة الداكنة", "Dark map"],
  "map.unavailable": ["تعذّر تشغيل الخريطة ثلاثية الأبعاد. تحقق من الاتصال بالإنترنت ودعم WebGL. بقية الأدوات تعمل.", "The 3D map could not start. Check the internet connection and WebGL support. All other tools still work."],
  "demo.badge": ["بيانات أصول تجريبية", "Demo asset data"],

  "legend.status": ["الحالة", "Status"],
  "legend.loss": ["فقد السماكة", "Wall loss"],
  "legend.mode": ["تلوين الحلقات", "Course colouring"],
  "legend.healthy": ["أكثر من 5 سنوات", "RUL above 5 yr"],
  "legend.watch": ["2–5 سنوات", "RUL 2–5 yr"],
  "legend.critical": ["أقل من سنتين أو CUI", "RUL below 2 yr or CUI"],
  "legend.asBuilt": ["كما بُني", "As built"],
  "legend.atMinimum": ["عند T-min", "At T-min"],
  "status.healthy": ["آمن", "Safe"],
  "status.watch": ["مراقبة دورية", "Watch"],
  "status.critical": ["حرج", "Critical"],

  "timeline.label": ["الشريط الزمني للفحوصات", "Inspection timeline"],
  "timeline.play": ["تشغيل التسلسل الزمني", "Play the timeline"],
  "timeline.pause": ["إيقاف التسلسل الزمني", "Pause the timeline"],
  "timeline.value": ["{quarter}: {critical} حرج، {watch} مراقبة، {healthy} آمن", "{quarter}: {critical} critical, {watch} watch, {healthy} safe"],

  "assets.title": ["شجرة الأصول", "Asset tree"],
  "assets.search": ["ابحث بالاسم أو الرمز أو السبيكة", "Search name, tag or alloy"],
  "assets.filter": ["تصفية حسب الحالة", "Filter by status"],
  "assets.all": ["الكل", "All"],
  "assets.none": ["لا توجد أصول مطابقة.", "No matching assets."],
  "assets.count": ["{shown} من {total}", "{shown} of {total}"],
  "unit.years": ["سنة", "yr"],
  "unit.days": ["يوم", "days"],
  "over": ["أكثر من {value}", "over {value}"],

  "inspector.course": ["الحلقة {n}", "Course {n}"],
  "inspector.cml": ["نقطة القياس CML {n}", "CML {n}"],
  "inspector.courses": ["حلقات جدار الخزان", "Shell courses"],
  "inspector.cmls": ["نقاط قياس السماكة", "Thickness measurement points"],
  "inspector.governing": ["الحاكمة", "governing"],
  "inspector.identity": ["بطاقة الهوية الهندسية", "Engineering identity"],
  "inspector.alloy": ["السبيكة", "Alloy"],
  "inspector.size": ["الأبعاد", "Size"],
  "inspector.service": ["حرارة التشغيل", "Operating temperature"],
  "inspector.insulated": ["معزول", "insulated"],
  "inspector.bare": ["غير معزول", "uninsulated"],
  "inspector.nominal": ["السماكة الأصلية", "Original thickness"],
  "inspector.current": ["السماكة الحالية", "Current thickness"],
  "inspector.minimum": ["الحد الأدنى T-min", "Minimum T-min"],
  "inspector.inspected": ["تاريخ الفحص", "Inspected"],
  "inspector.rate": ["معدل التآكل CR", "Corrosion rate CR"],
  "inspector.longTerm": ["منذ التشغيل ({years} سنة)", "Since commissioning ({years} yr)"],
  "inspector.shortTerm": ["منذ Q1: {rate}", "Since Q1: {rate}"],
  "inspector.rul": ["العمر المتبقي RUL", "Remaining life RUL"],
  "inspector.rulFast": ["بمعدل Q1 الأسرع: {value}", "At the faster Q1 rate: {value}"],
  "inspector.next": ["الفحص التالي في موعد أقصاه", "Next survey no later than"],
  "inspector.nextRule": ["نصف RUL وفق {standard}", "Half of RUL per {standard}"],
  "inspector.salt": ["تسريع الرذاذ الملحي", "Salt-spray acceleration"],
  "inspector.saltNote": ["ISO 9223 • ميناء صحار", "ISO 9223 • Sohar Port"],
  "inspector.now": ["فوراً", "Immediately"],
  "inspector.curve": ["منحنى السماكة", "Thickness curve"],
  "inspector.chartLabel": ["السماكة من Q1 إلى Q4: {values} مم؛ الحد الأدنى {minimum} مم", "Thickness from Q1 to Q4: {values} mm; minimum {minimum} mm"],
  "inspector.alertLine": ["حد التنبيه", "Alert"],
  "inspector.atmosphere": ["متوسط أجواء {quarter}: رطوبة {humidity}%، كلوريد {chloride} ملغ/م²·يوم، بلل {wetness} ساعة/يوم", "{quarter} mean atmosphere: RH {humidity}%, chloride {chloride} mg/m²·day, wetness {wetness} h/day"],
  "inspector.thermal": ["محاكاة الفحص الحراري CUI", "CUI thermal inspection simulation"],
  "inspector.thermalWet": ["احتباس رطوبة تحت العزل", "Moisture trapped under insulation"],
  "inspector.thermalDry": ["عزل جاف • لا بقع ساخنة", "Dry insulation • no hot spots"],
  "inspector.thermalBare": ["سطح غير معزول • لا ينطبق CUI", "Uninsulated surface • CUI does not apply"],
  "inspector.thermalNote": ["صورة محاكاة وليست قراءة كاميرا حرارية.", "Simulated image, not a thermal-camera reading."],
  "inspector.action": ["التوصية", "Recommendation"],
  "rec.cui": ["انزع العزل عند الموضع المشتبه به، وافحص السطح بصرياً وبالموجات فوق الصوتية (UT)، ثم أصلح حاجز الرطوبة.", "Strip the insulation at the suspect spot, inspect visually and by UT, then repair the moisture barrier."],
  "rec.critical.tank": ["أجرِ تقييم صلاحية وفق API 653 / API 579 قبل استمرار التشغيل، وادرس خفض منسوب السائل أو ترقيع الحلقة.", "Assess fitness for service per API 653 / API 579 before continued operation; consider a lower fill level or a patch plate."],
  "rec.critical.pipe": ["أجرِ تقييم صلاحية وفق API 570 / API 579 قبل استمرار التشغيل، وادرس خفض الضغط أو استبدال المقطع.", "Assess fitness for service per API 570 / API 579 before continued operation; consider derating or replacing the spool."],
  "rec.watch": ["زِد وتيرة قياس السماكة، وراجع الطلاء والحماية الكاثودية قبل الفحص التالي.", "Measure thickness more often, and review coating and cathodic protection before the next survey."],
  "rec.healthy": ["استمر في برنامج الفحص الدوري.", "Continue the routine inspection programme."],

  "climate.title": ["ذكاء مناخي • 8 مناطق", "Climate intelligence • 8 regions"],
  "climate.briefing": ["الملخص اليومي", "Daily briefing"],
  "climate.findings": ["أبرز النتائج", "Key findings"],
  "climate.actions": ["إجراءات ذات أولوية", "Priority actions"],
  "climate.ranking": ["المناطق حسب معدل التآكل", "Regions by corrosion rate"],
  "climate.temperature": ["الحرارة", "Temperature"],
  "climate.humidity": ["الرطوبة", "Humidity"],
  "climate.wind": ["الرياح", "Wind"],
  "climate.windFrom": ["من {origin}", "from {origin}"],
  "climate.wetness": ["زمن البلل السنوي", "Annual time of wetness"],
  "climate.chloride": ["كلوريد 24 ساعة", "24 h chloride"],
  "climate.ofMean": ["{value}% من المتوسط السنوي", "{value}% of the annual mean"],
  "climate.salinity": ["مؤشر الملوحة", "Salinity index"],
  "climate.metal": ["المعدن", "Metal"],
  "climate.rate": ["المعدل", "Rate"],
  "climate.range": ["المدى المحتمل", "Likely range"],
  "climate.category": ["الفئة", "Category"],
  "climate.carbon_steel": ["فولاذ كربوني", "Carbon steel"],
  "climate.galvanized_steel": ["فولاذ مجلفن", "Galvanized steel"],
  "climate.aluminum": ["ألمنيوم", "Aluminium"],
  "climate.history": ["المتوسطات الشهرية من الأرشيف", "Monthly means from the archive"],
  "climate.metric.chloride": ["الكلوريد", "Chloride"],
  "climate.metric.humidity": ["الرطوبة", "Humidity"],
  "climate.metric.wetness": ["البلل", "Wetness"],
  "climate.fly": ["اعرض على الخريطة", "Show on the map"],
  "climate.loading": ["جارٍ تحميل البيانات…", "Loading data…"],
  "climate.archiveFailed": ["تعذّر تحميل الأرشيف.", "The archive could not be loaded."],
  "climate.failed": ["تعذّر تحميل بيانات المناخ. افتح المنصة عبر خادم ويب وتحقق من مجلد data.", "Climate data could not be loaded. Serve the platform over HTTP and check the data folder."],
  "climate.retry": ["إعادة المحاولة", "Retry"],
  "climate.disclaimer": ["تقديرات فرز من نماذج الطقس، وليست تصنيفاً معتمداً وفق ISO 9223.", "Screening estimates from weather models, not a certified ISO 9223 classification."],
  "alert.salt_spray": ["رذاذ ملحي حرج", "Critical salt spray"],
  "alert.humidity_peak": ["ذروة رطوبة", "Humidity peak"],

  "finance.title": ["حاسبة المخاطر المالية", "Financial risk calculator"],
  "finance.scope": ["نطاق الحساب", "Scope"],
  "finance.scopeAll": ["كل الأصول", "All assets"],
  "finance.scopeSelected": ["الأصل المحدد: {tag}", "Selected asset: {tag}"],
  "finance.region": ["أجواء الموقع", "Site atmosphere"],
  "finance.horizon": ["الأفق الزمني", "Horizon"],
  "finance.downtimeDays": ["أيام التوقف لكل حادث", "Downtime per failure"],
  "finance.downtimeCost": ["كلفة يوم التوقف (ر.ع.)", "Cost per downtime day (OMR)"],
  "finance.repairShare": ["كلفة الإصلاح من قيمة الأصل", "Repair cost, share of asset value"],
  "finance.programCost": ["كلفة البرنامج الوقائي (ر.ع.)", "Preventive programme cost (OMR)"],
  "finance.effectiveness": ["خفض البرنامج لمعدل التآكل", "Corrosion-rate reduction"],
  "finance.untreated": ["الخسارة المتوقعة دون تدخل", "Expected loss without action"],
  "finance.treated": ["الخسارة المتوقعة مع البرنامج", "Expected loss with the programme"],
  "finance.net": ["صافي الوفر", "Net saving"],
  "finance.roi": ["العائد على الاستثمار", "Return on investment"],
  "finance.payback": ["سنة استرداد الكلفة", "Payback year"],
  "finance.paybackNone": ["لا يُسترد", "Not reached"],
  "finance.curve": ["الخسارة المتوقعة التراكمية", "Cumulative expected loss"],
  "finance.curveLabel": ["بعد {years} سنة: {untreated} ر.ع. دون تدخل و{treated} ر.ع. مع البرنامج", "After {years} years: OMR {untreated} without action, OMR {treated} with the programme"],
  "finance.lineUntreated": ["دون تدخل", "No action"],
  "finance.lineTreated": ["مع البرنامج", "Programme"],
  "finance.drivers": ["الأصول الأعلى خسارة متوقعة", "Largest expected losses"],
  "finance.probability": ["احتمال {value}%", "{value}% probability"],
  "finance.note": ["نموذج فرز بقيم افتراضية قابلة للتعديل: احتمال بلوغ T-min بتوزيع لوغاريتمي للمعدل (σ = {spread})، ومضاعفة المعدل عند وجود CUI (×{cui})، دون خصم زمني. {rate} دولار لكل ريال.", "Screening model with editable placeholder values: probability of reaching T-min from a lognormal rate (σ = {spread}), CUI rate factor ×{cui}, undiscounted. {rate} USD per OMR."],

  "data.title": ["البيانات والتقارير", "Data and reports"],
  "gateway.title": ["بوابة الروبوتات والحساسات (IoT Telemetry Gateway)", "IoT Telemetry Gateway"],
  "gateway.hint": ["يرسل روبوت الفحص أو الحساس قراءته إلى هذا الرابط، فتُحفظ ويتحدث التوأم الرقمي فوراً.", "A crawler or sensor posts its reading to this address. It is saved and the twin updates at once."],
  "gateway.webhook": ["رابط Webhook", "Webhook URL"],
  "gateway.sample": ["مثال على حزمة الإرسال", "Example packet"],
  "gateway.copy": ["نسخ", "Copy"],
  "gateway.copied": ["نُسخ.", "Copied."],
  "gateway.copyFailed": ["منع المتصفح النسخ. حدّد النص وانسخه يدوياً.", "The browser blocked copying. Select the text and copy it by hand."],
  "gateway.ping": ["محاكاة إرسال لاسلكي من روبوت فحص (Live Robot Ping)", "Live Robot Ping (simulated)"],
  "gateway.pingShort": ["محاكاة روبوت فحص", "Simulate a robot ping"],
  "gateway.pingHint": ["قراءة وهمية على هذا الجهاز وحده، لا تُحفظ في السحابة.", "A made-up reading on this device only. It is never saved to the cloud."],
  "gateway.follow": ["تنتقل الكاميرا إلى كل قراءة واردة", "Camera follows incoming readings"],
  "gateway.clear": ["إزالة القراءات المحاكاة", "Remove simulated readings"],
  "gateway.log": ["سجل البث الحي", "Live telemetry log"],
  "gateway.logNote": ["الأوقات بتوقيت مسقط (UTC+4).", "Times are Muscat time (UTC+4)."],
  "gateway.empty": ["لا حزم واردة بعد. جرّب زر المحاكاة.", "No packets yet. Try the simulated ping."],
  "gateway.rul": ["المتبقي {value}", "RUL {value}"],
  "gateway.simulated": ["محاكاة", "Simulated"],
  "gateway.received": ["قراءة جديدة", "New reading"],
  "gateway.state.guest": ["سجّل الدخول لاستقبال قراءات حقيقية", "Sign in to receive real readings"],
  "gateway.state.connecting": ["يتصل بالبث الحي…", "Connecting to the live stream…"],
  "gateway.state.live": ["البث الحي متصل", "Live stream connected"],
  "gateway.state.offline": ["بلا إنترنت. تصل القراءات الفائتة عند عودة الاتصال", "Offline. Missed readings arrive once you reconnect"],
  "gateway.state.failed": ["انقطع البث الحي. تتكرر المحاولة تلقائياً", "Live stream interrupted. Retrying automatically"],
  "gateway.state.setup": ["البوابة غير مهيأة في السحابة. شغّل supabase/telemetry.sql", "The gateway is not set up in the cloud. Run supabase/telemetry.sql"],
  "gateway.keys": ["مفاتيح الأجهزة", "Device keys"],
  "gateway.keysHint": ["لكل جهاز مفتاح يُرسل في الترويسة x-api-key. ألغِه إن فُقد الجهاز.", "Each device sends its key in the x-api-key header. Revoke it if the device is lost."],
  "gateway.keyName": ["اسم الجهاز، مثل crawler-07", "Device name, such as crawler-07"],
  "gateway.issue": ["إصدار مفتاح", "Issue key"],
  "gateway.newKey": ["انسخ المفتاح الآن، فلن يظهر مرة أخرى.", "Copy the key now. It will not be shown again."],
  "gateway.revoke": ["إلغاء مفتاح {name}", "Revoke the key of {name}"],
  "gateway.confirmRevoke": ["إلغاء مفتاح {name}؟ سيتوقف الجهاز عن الإرسال فوراً.", "Revoke the key of {name}? The device can no longer send readings."],
  "gateway.keysFailed": ["تعذّر تنفيذ الطلب. تحقق من الاتصال وحاول مجدداً.", "The request failed. Check the connection and try again."],

  "dispatch.button": ["إرسال أمر تدخل عبر واتساب (WhatsApp Dispatch)", "Send intervention order (WhatsApp Dispatch)"],
  "dispatch.title": ["أمر تدخل لسلامة الأصول", "Asset integrity intervention order"],
  "dispatch.from": ["منصة رِصد | ذكاء التآكل", "RASD | Corrosion Intelligence"],
  "dispatch.asset": ["الأصل", "Asset"],
  "dispatch.site": ["المنشأة", "Site"],
  "dispatch.point": ["الموضع الحرج", "Critical location"],
  "dispatch.status": ["الحالة", "Status"],
  "dispatch.thickness": ["السماكة المتبقية", "Remaining thickness"],
  "dispatch.thicknessValue": ["{current} (الأصلية {nominal}، والحد الأدنى {minimum})", "{current} (nominal {nominal}, minimum {minimum})"],
  "dispatch.rate": ["معدل التآكل", "Corrosion rate"],
  "dispatch.rul": ["العمر المتبقي (RUL)", "Remaining life (RUL)"],
  "dispatch.cui": ["الرطوبة تحت العزل (CUI)", "Moisture under insulation (CUI)"],
  "dispatch.cuiYes": ["مرصودة", "detected"],
  "dispatch.cuiNo": ["غير مرصودة", "not detected"],
  "dispatch.cuiBare": ["لا ينطبق، الأصل غير معزول", "not applicable, the asset is not insulated"],
  "dispatch.inspected": ["آخر فحص", "Last inspection"],
  "dispatch.location": ["الإحداثيات", "Coordinates"],
  "dispatch.notice": ["بيانات أصول تجريبية وفرز أولي. يلزم اعتماد مهندس مؤهل قبل التنفيذ.", "Demo asset data and a first screening. A qualified engineer must approve before action."],
  "dispatch.simulated": ["تنبيه: القراءة محاكاة وليست قياساً فعلياً. لا تنفّذ أي إجراء بناءً عليها.", "Warning: this reading is simulated, not a real measurement. Do not act on it."],

  "data.import": ["استيراد فحص ميداني CSV", "Import field inspections (CSV)"],
  "data.importHint": ["الأعمدة: asset_id وquarter وthickness_mm. واختيارياً: course وinspection_type وdate وcui_detected.", "Columns: asset_id, quarter, thickness_mm. Optional: course, inspection_type, date, cui_detected."],
  "data.choose": ["اختر ملف CSV", "Choose a CSV file"],
  "data.drop": ["أو أفلته هنا", "or drop it here"],
  "data.sample": ["تطبيق عينة جاهزة", "Apply the sample"],
  "data.download": ["تنزيل العينة", "Download the sample"],
  "data.reset": ["استعادة البيانات الأصلية", "Restore the original data"],
  "data.importedOlder": ["استُوردت {count} قراءة من {file}، منها {older} أقدم من القراءة المسجّلة فلم تغيّر الحسابات.", "Imported {count} readings from {file}. {older} are older than the reading on record and did not change the results."],
  "data.imported": ["استُوردت {count} قراءة من {file}.", "Imported {count} readings from {file}."],
  "data.sampleName": ["العينة الجاهزة", "the sample"],
  "data.restored": ["أُلغي الاستيراد واستُعيدت بيانات العرض. بقيت قراءات الفحص الميداني.", "The import is undone and the demo data restored. Field readings were kept."],
  "data.privacy": ["يُعالج الملف داخل متصفحك ولا يُرفع إلى أي خادم.", "The file is processed in your browser and is never uploaded."],
  "data.report": ["التقرير التنفيذي", "Executive report"],
  "data.reportHint": ["تقرير A4 بلغة الواجهة الحالية للربع المحدد. اختر «حفظ كملف PDF» من نافذة الطباعة.", "An A4 report in the current language for the selected quarter. Choose “Save as PDF” in the print dialog."],
  "data.print": ["طباعة / PDF", "Print / PDF"],
  "data.sources": ["المصادر وحدود الاستخدام", "Sources and limits"],
  "data.sourcesText": ["الطقس وجودة الهواء من Open-Meteo (CC BY 4.0) وCopernicus CAMS. قيم الأصول وفحوصاتها ومواقعها تجريبية وليست بيانات تشغيلية.", "Weather and air quality from Open-Meteo (CC BY 4.0) and Copernicus CAMS. Asset values, inspections and locations are demonstrations, not operating data."],
  "data.archive": ["{rows} صفاً في الأرشيف", "{rows} archive rows"],

  "csvQuote": ["علامة اقتباس غير مغلقة في الملف.", "The file has an unclosed quotation mark."],
  "csvTooLarge": ["حجم الملف يتجاوز مليون حرف.", "The file exceeds one million characters."],
  "csvEmpty": ["الملف لا يحتوي صفوف فحص.", "The file has no inspection rows."],
  "csvColumns": ["الأعمدة asset_id وquarter وthickness_mm مطلوبة.", "The columns asset_id, quarter and thickness_mm are required."],
  "csvAsset": ["الصف {row}: رمز الأصل غير معروف.", "Row {row}: unknown asset."],
  "csvPoint": ["الصف {row}: رقم الحلقة أو النقطة يجب أن يكون من 1 إلى {max}.", "Row {row}: the course or CML must be 1 to {max}."],
  "csvQuarter": ["الصف {row}: الربع يجب أن يكون من Q1 إلى Q4.", "Row {row}: the quarter must be Q1 to Q4."],
  "csvThickness": ["الصف {row}: السماكة يجب أن تكون أكبر من صفر ولا تتجاوز {max} مم.", "Row {row}: thickness must be above zero and at most {max} mm."],
  "csvDate": ["الصف {row}: التاريخ غير صالح. استخدم YYYY-MM-DD بعد تاريخ التشغيل.", "Row {row}: invalid date. Use YYYY-MM-DD, after commissioning."],
  "csvDuplicate": ["الصف {row}: قراءة مكررة للأصل والحلقة والربع.", "Row {row}: duplicate reading for the same asset, course and quarter."],
  "csvUnreadable": ["تعذّرت قراءة الملف.", "The file could not be read."],

  "report.title": ["التقرير التنفيذي لسلامة الأصول", "Asset Integrity Executive Report"],
  "report.issued": ["تاريخ الإصدار", "Issued"],
  "report.period": ["فترة الفحص", "Inspection period"],
  "report.site": ["الموقع", "Site"],
  "report.data": ["بيانات المناخ", "Climate data"],
  "report.summary": ["الملخص", "Summary"],
  "report.summaryText": ["من أصل {total} أصلاً: {critical} حرج، و{watch} تحت المراقبة، و{healthy} آمن. أقصر عمر متبقٍ {rul} في {tag}.", "Of {total} assets, {critical} are critical, {watch} are on watch and {healthy} are safe. The shortest remaining life is {rul}, at {tag}."],
  "report.priority": ["الأصول الحرجة وتحت المراقبة", "Critical and watch assets"],
  "report.asset": ["الأصل", "Asset"],
  "report.location": ["الموضع", "Location"],
  "report.status": ["الحالة", "Status"],
  "report.next": ["الفحص التالي", "Next survey"],
  "report.recommendations": ["توصيات الصيانة", "Maintenance recommendations"],
  "report.none": ["لا توجد أصول حرجة أو تحت المراقبة.", "No critical or watch assets."],
  "report.climate": ["التآكل الجوي في المناطق الثماني", "Atmospheric corrosion in the eight regions"],
  "report.region": ["المنطقة", "Region"],
  "report.finance": ["المخاطر المالية خلال {years} سنة", "Financial risk over {years} years"],
  "report.simulated": ["تنبيه: يتضمن هذا التقرير قراءات محاكاة على: {tags}. أزلها من لوحة البيانات قبل اعتماده.", "Warning: this report includes simulated readings on: {tags}. Remove them in the data panel before relying on it."],
  "report.notice": ["قيم الأصول تجريبية، والمعادلات فرز أولي. يلزم اعتماد مهندس مؤهل وفق API 653 / API 570 قبل أي قرار تشغيل أو إصلاح.", "Asset values are demonstrations and the equations are a first screening. A qualified engineer must approve any operating or repair decision under API 653 / API 570."],
};

const LANGUAGES = ["ar", "en"];
const SEAS = { "بحر عُمان": "Sea of Oman", "بحر العرب": "Arabian Sea", "البر": "land" };
let language = "ar";

export const getLanguage = () => language;
export const setLanguage = (next) => { language = LANGUAGES.includes(next) ? next : "ar"; };
export const localized = (pair) => pair[language];
export const seaName = (name) => (language === "ar" ? name : SEAS[name] ?? name);

export function t(key, params = {}) {
  const entry = TEXT[key];
  if (!entry) throw new Error(`Missing interface text: ${key}`);
  return entry[LANGUAGES.indexOf(language)].replace(/\{(\w+)\}/g, (_, name) => params[name]);
}

export const formatNumber = (value, digits = 0) =>
  value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

const dateLocale = () => (language === "ar" ? "ar-OM-u-ca-gregory-nu-latn" : "en-GB");
export const formatDate = (value) =>
  new Date(value).toLocaleDateString(dateLocale(), { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Muscat" });
export const formatDateTime = (value) =>
  new Date(value).toLocaleString(dateLocale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Muscat" });
export const formatPacketTime = (value) =>
  new Date(value).toLocaleString(dateLocale(), {
    day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone: "Asia/Muscat",
  });
export const formatMonth = (month, style = "short") =>
  new Date(`${month}-15T00:00:00Z`).toLocaleDateString(dateLocale(), { month: style, timeZone: "UTC" });

export const lifeText = (rul) => (Number.isFinite(rul) && rul <= 50
  ? `${formatNumber(rul, 1)} ${t("unit.years")}`
  : t("over", { value: `50 ${t("unit.years")}` }));
export const pointName = (asset, index) => t(asset.kind === "tank" ? "inspector.course" : "inspector.cml", { n: index + 1 });
export const standard = (asset) => (asset.kind === "tank" ? "API 653" : "API 570");

export function recommendation(asset, point) {
  if (point.reading.cui) return t("rec.cui");
  return t(point.status === "critical" ? `rec.critical.${asset.kind}` : `rec.${point.status}`);
}

/** English counterpart of the Arabic-only `regional_insights.json`, built from the same status figures. */
export function englishBriefing(status, regionName) {
  const { metrics, by_sea: seas } = status.comparison;
  const find = (id) => status.locations.find((item) => item.location_id === id);
  const names = (items) => items.map((item) => regionName(item.location_id)).join(", ");
  const worst = find(metrics.carbon_steel_um_per_year.highest.location_id);
  const saltiest = find(metrics.chloride_24h_mg_m2_day.highest.location_id);
  const wettest = find(metrics.annual_tow_hours.highest.location_id);
  const alerts = status.locations.flatMap((item) => item.alerts.map((alert) => ({ ...alert, location_id: item.location_id })));
  const hardOnZinc = status.locations.filter((item) => item.galvanized_steel_category > item.estimated_iso_9223_category);
  const severe = status.locations.filter((item) =>
    [item.estimated_iso_9223_category, item.galvanized_steel_category, item.aluminum_category].some((category) => category >= "C5"));
  const saltShare = (100 * saltiest.chloride_24h_mg_m2_day) / saltiest.annual_chloride_mg_m2_day;
  const firstAction = {
    salt_spray: "Rinse exposed surfaces with fresh water, starting with those the rain does not reach.",
    humidity_peak: "Check thermal insulation and its jacketing for moisture or leaks (CUI risk).",
  };
  return {
    headline: `Most corrosive: ${regionName(worst.location_id)}, category ${worst.estimated_iso_9223_category}, with carbon steel losing ${formatNumber(worst.carbon_steel_um_per_year)} µm/yr. ${alerts.length ? `Critical alerts: ${alerts.length}.` : "No critical alerts."}`,
    key_findings: [
      `Highest salt load in the past 24 hours: ${regionName(saltiest.location_id)}, with estimated deposition of ${formatNumber(saltiest.chloride_24h_mg_m2_day)} mg/m²·day (${formatNumber(saltShare)}% of its annual mean).`,
      `Longest annual time of wetness: ${regionName(wettest.location_id)}, at ${formatNumber(wettest.annual_tow_hours)} hours.`,
      `Mean carbon-steel corrosion rate: ${Object.entries(seas).map(([sea, group]) => `${SEAS[sea] ?? sea} ${formatNumber(group.mean_carbon_steel_um_per_year)} µm/yr`).join(", ")}.`,
      ...(hardOnZinc.length ? [`Galvanizing is in a more severe category than carbon steel at: ${names(hardOnZinc)}.`] : []),
    ],
    priority_actions: [
      ...alerts.map((alert) => `${regionName(alert.location_id)}: ${firstAction[alert.type] ?? "Review the alert."}`),
      ...(severe.length ? [`Check that coating and galvanizing systems suit category C5 or worse at: ${names(severe)}.`] : []),
      `Confirm the estimates with ISO 9226 coupons and ISO 9225 chloride measurements, starting at ${regionName(worst.location_id)}.`,
    ],
  };
}

/** English version of the Arabic `notes` on a location. */
export function englishNotes(location) {
  const notes = [];
  const outside = (label, value, low, high) => {
    if (value < low || value > high) notes.push(`${label} (${formatNumber(value, 1)}) is outside the ISO 9223 equations (${low} to ${high}); rates use the nearest limit.`);
  };
  outside("Annual mean temperature", location.annual_temperature_c, -17.1, 28.7);
  outside("Annual mean humidity", location.annual_humidity_percent, 34, 93);
  outside("Sulphur dioxide deposition", location.annual_so2_mg_m2_day, 0.7, 150.4);
  outside("Chloride deposition", location.annual_chloride_mg_m2_day, 0.4, 760.5);
  if (location.location_id.startsWith("duqm")) notes.push("Model humidity at Duqm is about 9 points below airport observations; treat the rates as a lower bound.");
  return notes;
}
