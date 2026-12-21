// ============================================================
// 江ノ島ゲストハウス134 宿泊名簿 データ同期 GAS
// ============================================================
const FILE_NAME        = 'hotel134_data.json';
const RENTAL_FILE_NAME = 'rental_space_data.json';
const FOLDER_NAME      = '江ノ島GH宿泊データ';

// ── ファイル取得・作成ヘルパー ──────────────────────────────
function getFolder() {
  const folders = DriveApp.getFoldersByName(FOLDER_NAME);
  return folders.hasNext() ? folders.next() : DriveApp.createFolder(FOLDER_NAME);
}

// 自動メール添付ファイル用フォルダ（実体はDrive保存・cloudDataにはIDのみ）
const MAIL_ATTACH_FOLDER = 'メール添付ファイル';
function getMailAttachFolder() {
  const parent = getFolder();
  const it = parent.getFoldersByName(MAIL_ATTACH_FOLDER);
  return it.hasNext() ? it.next() : parent.createFolder(MAIL_ATTACH_FOLDER);
}

// ── パスポート画像フォルダ（実体はDrive保存・JSONにはファイルIDのみ）──
// base64画像をJSON本体に溜め込むとファイルが肥大化し、保存のたびに全画像を
// 再アップロードして遅く・壊れやすくなるため、画像はDriveへ分離しIDだけ保持する。
const PASSPORT_FOLDER = 'パスポート画像';
function getPassportFolder() {
  const parent = getFolder();
  const it = parent.getFoldersByName(PASSPORT_FOLDER);
  return it.hasNext() ? it.next() : parent.createFolder(PASSPORT_FOLDER);
}
// dataURL("data:image/jpeg;base64,....") をDriveへ保存しファイルIDを返す。失敗時はnull。
function _savePassportToDrive_(dataUrl, resId, idx) {
  try {
    const m = String(dataUrl||'').match(/^data:([^;]+);base64,(.*)$/);
    if (!m) return null;
    const mime = m[1] || 'image/jpeg';
    const ext = (mime.indexOf('png')>=0)?'png':(mime.indexOf('webp')>=0)?'webp':'jpg';
    const name = 'passport_' + (resId||'x') + '_' + (idx!=null?idx:0) + '_' + Date.now() + '.' + ext;
    const blob = Utilities.newBlob(Utilities.base64Decode(m[2]), mime, name);
    return getPassportFolder().createFile(blob).getId();
  } catch(e) { return null; }
}
// 本人確認写真もパスポートと同一スキーム（同一フォルダ・同一保存/復元関数）で扱う。
// 代表者1枚のみのため予約レコード(guestData[key])に1対1で紐づく。
function _saveIdentityToDrive_(dataUrl, resId) {
  try {
    const m = String(dataUrl||'').match(/^data:([^;]+);base64,(.*)$/);
    if (!m) return null;
    const mime = m[1] || 'image/jpeg';
    const ext = (mime.indexOf('png')>=0)?'png':(mime.indexOf('webp')>=0)?'webp':'jpg';
    const name = 'identity_' + (resId||'x') + '_' + Date.now() + '.' + ext;
    const blob = Utilities.newBlob(Utilities.base64Decode(m[2]), mime, name);
    return getPassportFolder().createFile(blob).getId();
  } catch(e) { return null; }
}
// ファイルID → dataURL("data:mime;base64,...")。表示用に復元。失敗時は空文字。
function _passportDataUrl_(fileId) {
  try {
    const f = DriveApp.getFileById(fileId);
    const blob = f.getBlob();
    return 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes());
  } catch(e) { return ''; }
}

function getOrCreateFile(fileName, emptyContent) {
  const files = DriveApp.getFilesByName(fileName);
  if (files.hasNext()) return files.next();
  return getFolder().createFile(fileName, JSON.stringify(emptyContent), MimeType.PLAIN_TEXT);
}

function getHotelFile() {
  return getOrCreateFile(FILE_NAME, {
    guestData:{}, cancelList:[], parkData:{}, surfList:[],
    staffNotes:[], salesData:{}, occCumul:{}, occGroups:{}, guestProfiles:{}, cleaningData:{},
    roomSettings:{}, rooms:[], roomPriorityMaster:{}, unassignedReservations:[],
    budgets:{},                                                    // ←追加
    staffNames:[], snTypes:[], priorityCleaningItems:[], priorityCleaningSettings:{},
    propertySettings:{},                                           // ←契約確認設定などタブレット表示設定
    repeatReminders:[],                                            // ←定期リマインド設定
    auditLog:[],                                                   // ←監査ログ（誰が・いつ・何を変更したか）
    posCategories:[], posProducts:[], posSales:[], posSettings:{}, // ←レジ（簡易POS）
    cleaningStaffList:[],                                          // ←清掃担当者一覧
    updatedAt: new Date().toISOString(), updatedBy:'init'
  });
}

function getRentalFile() {
  return getOrCreateFile(RENTAL_FILE_NAME, {
    rentalSpaceReservations: [],
    updatedAt: new Date().toISOString(), updatedBy:'init'
  });
}

function jsonOut(str) {
  return ContentService.createTextOutput(str).setMimeType(ContentService.MimeType.JSON);
}

// ============================================================
//  APIキー認証
//  ・ADMIN_KEY   : PMS（宿泊名簿）用。秘密。コードには書かずScript Propertiesのみに保持し、
//                  PMS側は初回起動時に入力→端末のlocalStorageへ保存する。
//  ・CHECKIN_KEY : チェックインアプリ用の限定キー。ゲストのスマホでも動く必要があるため
//                  HTMLに埋め込む（＝公開前提）。search/settings/checkinUpdateのみ許可し、
//                  パスポート画像はこのキーでは取得不可にする。
//  ・両キー未設定の間は従来通り全許可（移行猶予。setupApiKeys実行で有効化）。
// ============================================================
function _authLevel_(e) {
  const p = PropertiesService.getScriptProperties();
  const admin = p.getProperty('ADMIN_KEY') || '';
  const checkin = p.getProperty('CHECKIN_KEY') || '';
  if (!admin && !checkin) return 'admin';   // 未設定＝移行猶予モード（全許可）
  const key = (e && e.parameter && e.parameter.key) || '';
  if (admin && key === admin) return 'admin';
  if (checkin && key === checkin) return 'checkin';
  return null;
}
function _unauthorized_() {
  return jsonOut(JSON.stringify({ error: 'unauthorized: APIキーが無効です' }));
}

// 初期設定（GASエディタから1回実行）：キーを生成・保存してログに表示
function setupApiKeys() {
  const p = PropertiesService.getScriptProperties();
  // チェックインアプリ用キーはHTML埋め込み値と一致させる（公開前提の固定値）
  const CHECKIN = 'ck134_9f3a72c1d8e4';
  p.setProperty('CHECKIN_KEY', CHECKIN);
  let admin = p.getProperty('ADMIN_KEY');
  if (!admin) {
    admin = 'ak_' + Utilities.getUuid().replace(/-/g, '');
    p.setProperty('ADMIN_KEY', admin);
  }
  const msg = '設定完了。\n\n【ADMIN_KEY（PMS用・他人に教えない）】\n' + admin +
    '\n\n【CHECKIN_KEY（チェックインアプリ用・HTML埋め込み済み）】\n' + CHECKIN +
    '\n\nPMSを開くとAPIキーの入力を求められるので、上のADMIN_KEYを貼り付けてください。';
  Logger.log(msg);
  return msg;
}
// 認証を一時停止したい場合（トラブル時の退避用）：両キーを削除→全許可に戻る
function disableApiKeys() {
  const p = PropertiesService.getScriptProperties();
  p.deleteProperty('ADMIN_KEY'); p.deleteProperty('CHECKIN_KEY');
  return 'APIキーを削除しました（認証なしの従来動作に戻りました）';
}

// ── GET ──────────────────────────────────────────────────
//  type=rental   : レンタルスペースファイル
//  type=settings : 設定類のみ（巨大な guestData を含めない軽量レスポンス）
//  type=search   : 予約ID一致レコードのみ（データ量に依存しない検索）
//  それ以外      : 宿泊データ全体
// 最終更新時刻をScriptPropertiesにも保持（type=metaの高速応答用）
var UPDATED_AT_PROP_ = 'hotel_updatedAt';
function _setUpdatedAtProp_(iso){
  try { PropertiesService.getScriptProperties().setProperty(UPDATED_AT_PROP_, String(iso||'')); } catch(e) {}
}

function doGet(e) {
  try {
    const params = (e && e.parameter) ? e.parameter : {};
    const type = params.type || 'hotel';
    const auth = _authLevel_(e);           // 'admin' | 'checkin' | null
    if (!auth) return _unauthorized_();

    if (type === 'rental') {
      if (auth !== 'admin') return _unauthorized_();   // レンタルはPMS専用
      return jsonOut(getRentalFile().getBlob().getDataAsString());
    }

    // ── 超軽量：最終更新時刻のみ返す（リアルタイム同期のポーリング用）──
    // Driveファイルを読まずScriptPropertiesから返すため高速・低クォータ。
    // 数秒ごとに叩かれる前提なので、ここでファイル読込をしないことが重要。
    if (type === 'meta') {
      var ua = '';
      try { ua = PropertiesService.getScriptProperties().getProperty(UPDATED_AT_PROP_) || ''; } catch(e) {}
      if (!ua) {
        // 初回のみファイルから復元してプロパティへ書き戻す（以降はファイルを読まない）
        try {
          ua = (JSON.parse(getHotelFile().getBlob().getDataAsString()).updatedAt) || '';
          _setUpdatedAtProp_(ua);
        } catch(e) {}
      }
      return jsonOut(JSON.stringify({ updatedAt: ua }));
    }

    // 軽量設定エンドポイント：宿泊者データが何件に増えてもサイズ一定（checkinキーでも可）
    if (type === 'settings') {
      const data = JSON.parse(getHotelFile().getBlob().getDataAsString());
      return jsonOut(JSON.stringify({
        propertySettings: data.propertySettings || {},
        roomSettings:     data.roomSettings     || {},
        rooms:            data.rooms            || [],
        roomTypeRules:    ROOM_TYPE_RULES_,        // 部屋タイプ判定ルールを配布（一元化・レビュー#12）
        updatedAt:        data.updatedAt        || ''
      }));
    }

    // 予約ID検索エンドポイント：一致する予約レコードのみ返す（checkinキーでも可）
    if (type === 'search') {
      const id = String(params.id || '').trim();
      const data = JSON.parse(getHotelFile().getBlob().getDataAsString());
      const guestData = data.guestData || {};
      const matches = {};
      if (id) {
        // ① 予約IDまたは共通チェックインID(groupId)が一致するセルを拾う
        Object.keys(guestData).forEach(k => {
          const g = guestData[k];
          if (!g) return;
          const gid = g.reservationId || g.id;
          if ((gid && String(gid).trim() === id) ||
              (g.groupId && String(g.groupId).trim() === id)) matches[k] = g;
        });
        // ② 複数部屋予約：見つかった予約が属するグループの全部屋を追加する。
        //    どの子予約のIDで検索しても、グループ全体が1回で取得できるようにする。
        var grpIds = {};
        Object.keys(matches).forEach(function(k){
          var g = matches[k];
          if (g && g.groupId) grpIds[String(g.groupId).trim()] = true;
        });
        if (Object.keys(grpIds).length) {
          Object.keys(guestData).forEach(function(k){
            if (matches[k]) return;
            var g = guestData[k];
            if (g && g.groupId && grpIds[String(g.groupId).trim()]) matches[k] = g;
          });
        }
      }
      // パスポート画像は管理者キーのみ取得可（予約IDの総当たりによる画像流出を防止）
      if (auth !== 'admin') { stripPassportImages(matches); }
      else { _hydratePassportImages_(matches); } // passportImageId → base64 に復元（PMS表示用）
      // 送信言語の自動判定結果を同梱（PMS側でロジックを二重実装しないため。保存JSONには影響しない）
      var langResolved = '';
      Object.keys(matches).forEach(function(k){ if(!langResolved) langResolved = _mailLang_(matches[k]); });
      return jsonOut(JSON.stringify({ guestData: matches, rooms: data.rooms || [], mailLangResolved: langResolved }));
    }

    // ── 氏名から予約を特定（チェックインアプリ：予約ID・QRのどちらも無い場合の救済）──
    // 【セキュリティ設計】氏名だけで他人の予約を引けると、そのままチェックインを完了させて
    //   他人の部屋番号・暗証番号を閲覧できてしまう。そのため以下の制約を課す：
    //   ・照合対象は「本日チェックイン予定（＝連泊の初日）」の予約のみ
    //   ・返すのは予約IDだけ。氏名・部屋・連絡先などの予約内容は一切返さない
    //   ・複数一致した場合は予約IDを返さない（他のお客様の氏名を候補として晒さないため）
    if (type === 'findByName') {
      const qname = _normNameForSearch_(params.name || '');
      if (!qname) return jsonOut(JSON.stringify({ count: 0 }));
      const data = JSON.parse(getHotelFile().getBlob().getDataAsString());
      const guestData = data.guestData || {};
      const today = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-M-d');
      const ids = {};
      Object.keys(guestData).forEach(function(k){
        const g = guestData[k];
        if (!g || g.cont) return;                       // 連泊の後続日は対象外（初日＝チェックイン日のみ）
        if (String(g.status||'') === 'cancelled') return;
        const pk = _parseKey_(k);
        if ((pk.y + '-' + pk.m + '-' + pk.d) !== today) return;
        if (_normNameForSearch_(g.name) !== qname) return;
        const gid = g.reservationId || g.id;
        if (gid) ids[String(gid).trim()] = true;
      });
      const list = Object.keys(ids);
      // 1件に確定した場合のみ予約IDを返す（0件・複数件では何も返さない）
      return jsonOut(JSON.stringify(
        list.length === 1 ? { count: 1, reservationId: list[0] } : { count: list.length }
      ));
    }

    // デフォルト：宿泊データ全体はPMS（管理者キー）専用
    if (auth !== 'admin') return _unauthorized_();
    // 重いパスポート画像は除外して軽量化。画像は type=search（予約編集を開いた時）でのみ取得する。
    const data = JSON.parse(getHotelFile().getBlob().getDataAsString());
    stripPassportImages(data.guestData);
    data.roomTypeRules = ROOM_TYPE_RULES_; // 部屋タイプ判定ルールを配布（応答にのみ付与・保存JSONは不変）
    return jsonOut(JSON.stringify(data));
  } catch(err) {
    return jsonOut(JSON.stringify({ error: err.message }));
  }
}

// passportImageId を持つ宿泊者に、表示用のbase64(passportImage)を復元して埋める（メモリ上のみ）
function _hydratePassportImages_(guestData) {
  if (!guestData) return;
  Object.keys(guestData).forEach(function(k){
    var g = guestData[k];
    if (!g) return;
    if (Array.isArray(g.guests)) {
      g.guests.forEach(function(x){
        if (x && !x.passportImage && x.passportImageId) {
          var url = _passportDataUrl_(x.passportImageId);
          if (url) x.passportImage = url;
        }
      });
    }
    // 本人確認写真（予約に1枚）も同様に復元
    if (!g.identityPhoto && g.identityPhotoId) {
      var iurl = _passportDataUrl_(g.identityPhotoId);
      if (iurl) g.identityPhoto = iurl;
    }
  });
}

// 【一度だけ実行】既存のbase64パスポート画像をDriveへ移行し、JSON本体からbase64を除去してIDに置換。
// GASエディタで migratePassportImages() を実行するだけ。JSONが大幅に軽くなり保存が高速・安全になる。
function migratePassportImages() {
  var lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    var file = getHotelFile();
    var data = JSON.parse(file.getBlob().getDataAsString());
    var gd = data.guestData || {};
    var moved = 0, kept = 0;
    Object.keys(gd).forEach(function(k){
      var g = gd[k];
      if (!g || !Array.isArray(g.guests)) return;
      g.guests.forEach(function(x, i){
        if (x && typeof x.passportImage === 'string' && x.passportImage.indexOf('data:') === 0) {
          var pid = _savePassportToDrive_(x.passportImage, (g.reservationId||g.id||k), i);
          if (pid) { x.passportImageId = pid; delete x.passportImage; moved++; }
          else { kept++; } // 変換失敗時はbase64を残す（消さない）
        }
      });
    });
    if (moved > 0) file.setContent(JSON.stringify(data));
    var msg = 'パスポート画像移行: ' + moved + '件をDriveへ移動' + (kept? '（変換失敗で据置 '+kept+'件）':'');
    Logger.log(msg);
    return msg;
  } finally { lock.releaseLock(); }
}

// guestData内の guests[].passportImage を取り除く（メモリ上のみ・ファイルは変更しない）
function stripPassportImages(guestData) {
  if (!guestData) return;
  Object.keys(guestData).forEach(k => {
    const g = guestData[k];
    if (!g) return;
    if (Array.isArray(g.guests)) {
      g.guests.forEach(x => { if (x && x.passportImage) delete x.passportImage; });
    }
    if (g.identityPhoto) delete g.identityPhoto; // 本人確認写真も軽量化のため除去（IDは保持）
  });
}

// 保存時に、payload側で欠落しているpassportImageを既存ファイルの値で補完（画像消失を防止）
function mergePassportImages(incomingGuestData, existingGuestData) {
  if (!incomingGuestData || !existingGuestData) return;
  Object.keys(incomingGuestData).forEach(k => {
    const ig = incomingGuestData[k];
    const eg = existingGuestData[k];
    if (!ig || !eg) return;
    if (Array.isArray(ig.guests) && Array.isArray(eg.guests)) {
      ig.guests.forEach((guest, i) => {
        if (!guest || !eg.guests[i]) return;
        // 旧base64・新ID どちらも、incomingに無ければ既存値を保全（画像消失防止）
        if (!guest.passportImage   && eg.guests[i].passportImage)   guest.passportImage   = eg.guests[i].passportImage;
        if (!guest.passportImageId && eg.guests[i].passportImageId) guest.passportImageId = eg.guests[i].passportImageId;
      });
    }
    // 本人確認写真も同様に保全（PMSが画像なしで保存しても消えないように）
    if (!ig.identityPhoto   && eg.identityPhoto)   ig.identityPhoto   = eg.identityPhoto;
    if (!ig.identityPhotoId && eg.identityPhotoId) ig.identityPhotoId = eg.identityPhotoId;
  });
}

// ── 自動メールの送信済み記録を保全する ──────────────────────
// mailSent / mailHistory を書くのはGAS（サーバー）だけで、PMS側のフォームや
// CSV取込はこれらを一切持たない。そのためクライアントが予約セルを作り直して
// 保存すると、サーバーにしか無い送信済み記録が丸ごと消え、
// 「まだ送っていない」と判定されて同じメールが再送されてしまう。
// （3wayマージはセル単位で「ローカル優先」のため、クライアント側では守れない）
// ここでサーバー側の記録を必ず復元し、どの保存経路からでも消えないようにする。
// 消すことはせず、既存値を補うだけなので、手動送信でクライアントが追加した
// mailHistory も失われない。
function mergeMailFlags(incomingGuestData, existingGuestData) {
  if (!incomingGuestData || !existingGuestData) return;
  // 予約IDごとの記録も作る。取込で日付・部屋が変わるとセルのキーが変わり、
  // キー一致では復元できないため、予約IDで拾えるようにしておく。
  const byResId = {};
  Object.keys(existingGuestData).forEach(k => {
    const eg = existingGuestData[k];
    if (!eg || !eg.reservationId) return;
    const id = String(eg.reservationId);
    const slot = byResId[id] || (byResId[id] = { mailSent:{}, mailHistory:{} });
    ['mailSent','mailHistory'].forEach(prop => {
      const src = eg[prop];
      if (!src) return;
      Object.keys(src).forEach(mk => { if (slot[prop][mk] === undefined) slot[prop][mk] = src[mk]; });
    });
  });
  Object.keys(incomingGuestData).forEach(k => {
    const ig = incomingGuestData[k];
    if (!ig) return;
    const eg = existingGuestData[k];
    const fallback = (!eg && ig.reservationId) ? byResId[String(ig.reservationId)] : null;
    const src = eg || fallback;
    if (!src) return;
    ['mailSent','mailHistory'].forEach(prop => {
      const sv = src[prop];
      if (!sv) return;
      Object.keys(sv).forEach(mk => {
        if (sv[mk] === undefined || sv[mk] === null) return;
        ig[prop] = ig[prop] || {};
        if (ig[prop][mk] === undefined) ig[prop][mk] = sv[mk];   // 既存値を補うだけ（上書き・削除はしない）
      });
    });
  });
}

// ── POST：payload.type=rental なら rental ファイルに保存 ──────
function doPost(e) {
  try {
    const payload = JSON.parse(e.postData.contents);

    // ── APIキー認証（キーはURLの ?key= で受け取る）──
    // checkinUpdate はチェックインアプリの限定キーでも可。それ以外の書き込みはPMS（管理者キー）専用。
    const auth = _authLevel_(e);
    if (!auth) return _unauthorized_();
    if (payload.type !== 'checkinUpdate' && auth !== 'admin') return _unauthorized_();

    if (payload.type === 'rental') {
      // レンタルスペース専用ファイルに保存
      const file = getRentalFile();
      const newData = {
        rentalSpaceReservations: payload.rentalSpaceReservations || [],
        updatedAt: new Date().toISOString(),
        updatedBy: payload.updatedBy || '不明'
      };
      file.setContent(JSON.stringify(newData));
      return ContentService
        .createTextOutput(JSON.stringify({ status:'ok', type:'rental', updatedAt:newData.updatedAt }))
        .setMimeType(ContentService.MimeType.JSON);

    } else if (payload.type === 'uploadAttachment') {
      // メール添付ファイルをDriveに保存し、cloudDataに格納するファイルID等を返す。
      // 実体はDrive、JSONにはIDのみ（Base64を保存しない設計）。
      const b64 = payload.dataBase64 || '';
      if (!b64) return jsonOut(JSON.stringify({ error: 'no file data' }));
      const name = payload.name || ('attachment_' + Date.now());
      const mime = payload.mimeType || 'application/octet-stream';
      const blob = Utilities.newBlob(Utilities.base64Decode(b64), mime, name);
      const f = getMailAttachFolder().createFile(blob);
      return jsonOut(JSON.stringify({
        status: 'ok', type: 'uploadAttachment',
        id: f.getId(), name: f.getName(),
        url: 'https://drive.google.com/file/d/' + f.getId() + '/view'
      }));

    } else if (payload.type === 'mailPreview') {
      // メールプレビュー：実際に送信する完成データを返す（送信はしない）
      var prevData=_mailLoad_(); var prevGd=prevData.guestData||{};
      var prevResId=String(payload.reservationId||'').trim();
      var prevMailKey=String(payload.mailKey||'');
      var prevGkey=null, prevG=null;
      Object.keys(prevGd).some(function(k){ var r=prevGd[k]; if(r&&!r.cont&&String(r.reservationId||'').trim()===prevResId){prevGkey=k;prevG=r;return true;} return false; });
      if(!prevG) return jsonOut(JSON.stringify({error:'reservation not found'}));
      var prevMs=_msCfg_(prevData); var prevCfg=prevMs[prevMailKey];
      if(!prevCfg) return jsonOut(JSON.stringify({error:'mail type not configured: '+prevMailKey}));
      var prevLang=payload.lang||_mailLang_(prevG);
      var prevCtx=_mailCtx_(prevData, prevGkey, prevG, prevLang);
      // 部屋タイプ×言語のテンプレートを解決（送信時と同じフォールバックチェーン）
      var prevRt=_mailRoomTypeKey_(prevData, _mailRoomId_(prevGkey));
      var prevTpl=_mailResolveTpl_(prevCfg, prevRt, prevLang);
      if(!prevTpl) return jsonOut(JSON.stringify({error:'テンプレートが未設定です（部屋タイプ: '+(prevRt||'不明')+'）。自動メール配信設定で本文を入力してください。'}));
      var prevSubj=_mailRender_(prevTpl.subject, prevCtx);
      var prevBody=_mailRender_(prevTpl.body, prevCtx);
      var prevAttList=(prevTpl.attachments||[]).map(function(a){return{name:a.name||'',id:a.id||''};});
      // プレビューのQRも実際に送るものと同じ内容（予約IDの文字列）にする
      var prevQrUrl=(prevMailKey==='checkinCode'&&prevCfg.qr)?_mailQrPayload_(prevG):null;
      return jsonOut(JSON.stringify({status:'ok',type:'mailPreview',to:prevG.email||'',lang:prevTpl.lang,roomType:prevRt||'',subject:prevSubj,body:prevBody,attachments:prevAttList,qrUrl:prevQrUrl||null}));

    } else if (payload.type === 'runAutoMails') {
      // CSV取込の直後など、定期トリガー(30分間隔)を待たずに自動送信を走らせる。
      // 送信条件・ガードはすべて runAutoMails 側のものをそのまま使うため、
      // この入口から条件を迂回して送信されることはない。
      // 多重起動（取込連打・複数端末）での二重送信を防ぐためロックで直列化し、
      // ロックが取れない場合は「他で実行中」とみなして何もしない。
      // ロックは runAutoMails() 本体が持つ（時限トリガー経由の実行も必ず直列化される）
      var amSent = runAutoMails();
      return jsonOut(JSON.stringify({status:'ok', type:'runAutoMails', sent:amSent||0}));

    } else if (payload.type === 'sendMail') {
      // 手動メール送信：1通送信してmailHistoryを保存
      // 読み→送信→書きの間にPMSの全体保存が割り込むとmailHistoryが消えるためロックで直列化
      var smLock = LockService.getScriptLock();
      try { smLock.waitLock(10000); }
      catch(lockErr) { return jsonOut(JSON.stringify({ error: 'busy: サーバーが混み合っています。数秒後に再試行してください' })); }
      try {
      var sndData=_mailLoad_(); var sndGd=sndData.guestData||{};
      var sndResId=String(payload.reservationId||'').trim();
      var sndMailKey=String(payload.mailKey||'');
      var sndGkey=null, sndG=null;
      Object.keys(sndGd).some(function(k){ var r=sndGd[k]; if(r&&!r.cont&&String(r.reservationId||'').trim()===sndResId){sndGkey=k;sndG=r;return true;} return false; });
      if(!sndG) return jsonOut(JSON.stringify({error:'reservation not found'}));
      if(!(sndG.email||'').trim()) return jsonOut(JSON.stringify({error:'no email address'}));
      var sndMs=_msCfg_(sndData); var sndCfg=sndMs[sndMailKey];
      if(!sndCfg) return jsonOut(JSON.stringify({error:'mail type not configured: '+sndMailKey}));
      // 施設ごとの送信可否は「自動」配信の設定なので、手動送信では適用しない
      var sndOpts={ignoreRoomTypeGuard:true}; if(payload.lang)sndOpts.lang=payload.lang;
      var sndResult=_mailSendOne_(sndData, sndMailKey, sndG, sndGkey, sndMailKey, sndCfg, sndOpts);
      if(!sndResult||!sndResult.sent) return jsonOut(JSON.stringify({error:'send failed',detail:JSON.stringify(sndResult)}));
      var sndNow=new Date().toISOString();
      sndG.mailHistory=sndG.mailHistory||{}; sndG.mailHistory[sndMailKey]=sndNow;
      _mailSave_(sndData);
      return jsonOut(JSON.stringify({status:'ok',type:'sendMail',to:sndResult.to,sentAt:sndNow}));
      } finally { smLock.releaseLock(); }

    } else if (payload.type === 'checkinUpdate') {
      // ── チェックイン確定の「部分更新」：予約ID一致レコードだけをサーバー側で更新 ──
      // 全DBのダウンロード/再アップロードを回避し、クライアントは差分＋写真のみ送信。
      // 読み→書きの間にPMSの全体保存が割り込むとチェックイン内容が消えるためロックで直列化
      const ciLock = LockService.getScriptLock();
      try { ciLock.waitLock(10000); }
      catch(lockErr) { return jsonOut(JSON.stringify({ error: 'busy: サーバーが混み合っています。数秒後に再試行してください' })); }
      try {
      const file = getHotelFile();
      const data = JSON.parse(file.getBlob().getDataAsString());
      const guestData = data.guestData || {};
      const targetId = String(payload.reservationId || '').trim();
      if (!targetId) {
        return jsonOut(JSON.stringify({ error: 'checkinUpdate: no reservationId' }));
      }
      const status   = payload.status || 'checked_in';
      const nowIso   = payload.checkedInAt || new Date().toISOString();
      const agreement = payload.agreement || null;
      const contact   = payload.contact || {};
      const finalGuests = Array.isArray(payload.guests) ? payload.guests : [];
      // パスポート画像(base64)はDriveへ保存し、JSONにはファイルID(passportImageId)のみ残す。
      // これによりJSON本体の肥大化・毎保存の再アップロードを回避する。
      finalGuests.forEach(function(g, i){
        if (g && typeof g.passportImage === 'string' && g.passportImage.indexOf('data:') === 0) {
          var pid = _savePassportToDrive_(g.passportImage, targetId, i);
          if (pid) g.passportImageId = pid;
          delete g.passportImage; // base64はJSONに残さない
        }
      });
      // 本人確認写真（代表者1枚・予約に1対1）もDriveへ保存しIDのみJSONに残す
      var identityPhotoId = null;
      if (typeof payload.identityPhoto === 'string' && payload.identityPhoto.indexOf('data:') === 0) {
        identityPhotoId = _saveIdentityToDrive_(payload.identityPhoto, targetId);
      }
      // IDは軽量なので全レコードに保持（表示側はどのレコードからでも参照可能）
      const finalGuestsLight = finalGuests;
      // 年付きキー(y:m:r:d)/2026形式(m:r:d)の両方で正しく日付順に並べる
      const keyDateNum = function(k){ var pk=_parseKey_(k); return (pk.y||0)*10000 + (pk.m||0)*100 + (pk.d||0); };
      // 複数部屋予約：対象予約が属するグループを特定し、グループ内の全部屋を更新対象にする。
      // 一部の部屋だけチェックイン済みになる不整合を防ぐため、1回の更新でまとめて処理する。
      var groupId = '';
      Object.keys(guestData).forEach(function(k){
        var g = guestData[k]; if(!g) return;
        var gid = g.reservationId || g.id;
        if (gid && String(gid).trim() === targetId && g.groupId) groupId = String(g.groupId).trim();
      });
      if (!groupId) {
        // targetId 自体が共通チェックインIDの場合
        Object.keys(guestData).forEach(function(k){
          var g = guestData[k];
          if (!groupId && g && g.groupId && String(g.groupId).trim() === targetId) groupId = targetId;
        });
      }
      const matchingKeys = Object.keys(guestData).filter(function(k){
        var g=guestData[k]; if(!g) return false;
        var gid=g.reservationId||g.id;
        if (gid && String(gid).trim()===targetId) return true;
        return !!(groupId && g.groupId && String(g.groupId).trim()===groupId);
      }).sort(function(a,b){ return keyDateNum(a)-keyDateNum(b); });
      const anchorKey = matchingKeys[0];
      var updated = 0;
      matchingKeys.forEach(function(k){
        var g = guestData[k]; if(!g) return;
        g.status = status;
        g.checkedInAt = nowIso;
        if (agreement && agreement.accepted) {
          g.agreementAccepted = true;
          g.agreementAcceptedAt = agreement.acceptedAt || '';
          g.agreementLanguage = agreement.language || '';
          g.agreementMethod = agreement.method || '';
          if (agreement.method === 'signature' && agreement.signature) g.agreementSignature = agreement.signature;
        }
        if (contact.email) g.email = contact.email;
        if (contact.phone) g.phone = contact.phone;
        if (finalGuests.length) {
          g.guests = (k === anchorKey) ? finalGuests : finalGuestsLight;
        }
        // 本人確認写真は予約単位。IDは軽量なので連泊の全レコードに保持する
        if (identityPhotoId) g.identityPhotoId = identityPhotoId;
        updated++;
      });
      data.updatedAt = new Date().toISOString();
      data.updatedBy = payload.updatedBy || 'checkin-app';
      file.setContent(JSON.stringify(data));
      _setUpdatedAtProp_(data.updatedAt);   // ポーリング(type=meta)へ即反映
      return jsonOut(JSON.stringify({ status:'ok', type:'checkinUpdate', updated: updated }));
      } finally { ciLock.releaseLock(); }

    } else {
      // 宿泊データファイルに保存（rentalSpaceReservations は含めない）
      // 防御ガード：guestData が未指定のPOSTでは絶対に全体を空で上書きしない（誤爆・データ消失防止）。
      if (payload.guestData === undefined || payload.guestData === null) {
        return jsonOut(JSON.stringify({ error: 'guestData missing; save skipped to prevent data loss' }));
      }
      // ── 書き込みロック：複数端末の同時保存を直列化（読み→比較→書きの割り込み防止）──
      const lock = LockService.getScriptLock();
      try { lock.waitLock(10000); }
      catch(lockErr) { return jsonOut(JSON.stringify({ error: 'busy: サーバーが混み合っています。数秒後にもう一度保存してください' })); }
      try {
      const file = getHotelFile();
      // 既存ファイルを読み込み（競合検知とpassportImageマージの両方に使用）
      let existing = null;
      try { existing = JSON.parse(file.getBlob().getDataAsString()); } catch(readErr) { /* 初回等 */ }
      // ── 競合検知：クライアントが最後に読んだ時点(baseUpdatedAt)より新しい保存が既にあれば上書きせず通知 ──
      // 「後から保存した端末が黙って勝つ」事故（mailSentフラグ消失事故と同型）を防ぐ。
      if (existing && existing.updatedAt && payload.baseUpdatedAt &&
          payload.baseUpdatedAt !== existing.updatedAt) {
        // serverDataは画像を除いて返す（doGetと同じ軽量化。画像はmergePassportImagesで保全される）
        stripPassportImages(existing.guestData);
        return jsonOut(JSON.stringify({ status:'conflict', serverData: existing }));
      }
      // 既存ファイルのpassportImageを保持：起動時GETで画像を除外しているため、
      // クライアントが画像なしで保存しても既存の画像が消えないようマージする。
      const incomingGuestData = payload.guestData || {};
      if (existing) mergePassportImages(incomingGuestData, existing.guestData || {});
      if (existing) mergeMailFlags(incomingGuestData, existing.guestData || {});
      const newData = {
  guestData:   incomingGuestData   || {},
  cancelList:  payload.cancelList  || [],
  parkData:    payload.parkData    || {},
  surfList:    payload.surfList    || [],
  staffNotes:  payload.staffNotes  || [],
  salesData:   payload.salesData   || {},
  occCumul:    payload.occCumul    || {},
  occGroups:   payload.occGroups   || {},   // ←稼働率：施設・部屋タイプ別の内訳（2026年11月〜記録）
  guestProfiles: payload.guestProfiles || {}, // ←お客様単位の継続情報（リピートメモ）
  cleaningData:payload.cleaningData|| {},
  roomSettings:        payload.roomSettings        || {},
  rooms:               payload.rooms               || [],
  roomPriorityMaster:  payload.roomPriorityMaster  || {},
  unassignedReservations: payload.unassignedReservations || [],
  budgets:             payload.budgets             || {},   // ←追加
  staffNames:              payload.staffNames              || [],
  snTypes:                 payload.snTypes                 || [],
  priorityCleaningItems:   payload.priorityCleaningItems   || [],
  priorityCleaningSettings:payload.priorityCleaningSettings|| {},
  propertySettings:        payload.propertySettings        || {},   // ←契約確認設定などタブレット表示設定
  repeatReminders:         payload.repeatReminders         || [],   // ←定期リマインド設定
  auditLog:                payload.auditLog                || [],   // ←監査ログ（誰が・いつ・何を変更したか）
  posCategories:           payload.posCategories           || [],   // ←レジ：カテゴリー
  posProducts:             payload.posProducts             || [],   // ←レジ：商品マスター
  posSales:                payload.posSales                || [],   // ←レジ：売上データ
  posSettings:             payload.posSettings             || {},   // ←レジ：店舗設定（PayPay QR等）
  cleaningStaffList:       payload.cleaningStaffList       || [],   // ←清掃担当者一覧
  updatedAt:   new Date().toISOString(),
  updatedBy:   payload.updatedBy   || '不明'
};
      file.setContent(JSON.stringify(newData));
      _setUpdatedAtProp_(newData.updatedAt);   // ポーリング(type=meta)へ即反映
      return ContentService
        .createTextOutput(JSON.stringify({ status:'ok', updatedAt:newData.updatedAt }))
        .setMimeType(ContentService.MimeType.JSON);
      } finally { lock.releaseLock(); }
    }

  } catch(err) {
    return ContentService
      .createTextOutput(JSON.stringify({ error: err.message }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

// ============================================================
//  自動メール送信（第2段階）  ※実ゲストへの誤送信を防ぐ安全設計
//   - 既定では自動送信は無効（Script Property MAIL_AUTOSEND='on' で有効化）
//   - 有効化前に primeMailFlags() で既存予約を「送信済み」にして過去分の一斉送信を防止
//   - sendTestMailToSelf() で自分宛にプレビュー送信可能
//   - 1回の実行あたり MAIL_SEND_CAP 通までに制限（暴走防止）
// ============================================================
const MAIL_KEYS = ['reservationCreated','checkinCode','checkin','checkout'];
const MAIL_SEND_CAP = 40;

// ── 自動配信の再開日ガード（2026/10/06 再開）─────────────────
// この2つの定数だけで「いつから」「どの予約まで」を制御する。
//  MAIL_START_YMD        : この日より前は自動送信を一切行わない（日本時間）
//  MAIL_MIN_CHECKOUT_YMD : チェックアウト日がこの日より前の予約は全種別で除外する
// 10/6チェックアウトの宿泊者へ送らないため、下限は 10/07 とする。
const MAIL_START_YMD        = '2026-10-06';
const MAIL_MIN_CHECKOUT_YMD = '2026-10-07';

// 日本時間での「YYYY-MM-DD」を返す。
// GASプロジェクトのタイムゾーン設定に依存すると、UTC設定のときに
// 「日本時間では10/6なのに10/5扱い」になり得るため、常にAsia/Tokyoで判定する。
function _jstYmd_(dt){ return Utilities.formatDate(dt||new Date(), 'Asia/Tokyo', 'yyyy-MM-dd'); }
// 「日本時間の壁掛け時計」をそのまま各要素に持つDateを返す。
// 予約データ側の日付は new Date(y, m-1, d) というタイムゾーンを持たない値なので、
// 現在日時もJSTの年月日時分に揃えてから比較する必要がある。
// （GASプロジェクトのタイムゾーンがUTC等でも判定がズレないようにするため）
function _jstNow_(){
  var s=Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd/HH/mm').split('/');
  return new Date(+s[0], (+s[1])-1, +s[2], +s[3], +s[4]);
}
// 予約データ由来の日付（GAS内でnew Date(y,m,d)として作られる素の日付）を
// カレンダー上の日付文字列として扱う。時差変換は行わない。
function _ymdOf_(dt){
  if(!dt)return '';
  var p=function(n){return String(n).padStart(2,'0');};
  return dt.getFullYear()+'-'+p(dt.getMonth()+1)+'-'+p(dt.getDate());
}
// 自動送信を開始してよい日か（日本時間で MAIL_START_YMD 以降か）
function _mailStartReached_(now){ return _jstYmd_(now) >= MAIL_START_YMD; }
// この予約が自動送信の対象範囲か（チェックアウト日が下限以降か）
// チェックアウト日が取れない場合は安全側に倒して対象外にする。
// ── 自動メールを送信する施設（部屋タイプ単位）─────────────────
// 宿泊名簿アプリの「✉ 自動メール配信設定」で設定し、
// mailSettings.sendRoomTypes = { 部屋タイプキー: true/false } に保存される。
// 設定が無い部屋タイプは下の既定値を使う（未指定なら送信する）。
// Sea Breeze 鎌倉・三浦は専用テンプレートが未整備で、設定しないままだと
// 共通テンプレートが送られてしまうため、既定で送信しない。
var MAIL_SEND_RT_DEFAULT_ = { sb_kamakura:false, sb_miura:false };
function _mailRoomTypeAllowed_(ms, rtKey){
  if(!rtKey)return false;                         // 部屋タイプを特定できない場合は送らない
  var m = ms && ms.sendRoomTypes;
  if(m && Object.prototype.hasOwnProperty.call(m, rtKey))return !!m[rtKey];
  return MAIL_SEND_RT_DEFAULT_[rtKey] !== false;
}
function _mailCheckoutEligible_(gd, key, g){
  var co=_checkoutDate_(gd, key, g);
  if(!co)return false;
  return _ymdOf_(co) >= MAIL_MIN_CHECKOUT_YMD;
}

function _mailOwner_(){ try { return Session.getActiveUser().getEmail() || Session.getEffectiveUser().getEmail(); } catch(e){ return Session.getEffectiveUser().getEmail(); } }
function _mailLoad_(){ return JSON.parse(getHotelFile().getBlob().getDataAsString()); }
function _mailSave_(data){ data.updatedAt=new Date().toISOString(); getHotelFile().setContent(JSON.stringify(data)); _setUpdatedAtProp_(data.updatedAt); }
function _msCfg_(data){ return ((data.propertySettings||{}).mailSettings)||{}; }

function _hasJapaneseChars_(s){ return /[぀-ヿ㐀-䶿一-鿿豈-﫿]/.test(String(s||'')); }
// ══════════════════════════════════════════════════════════
//  送信言語の判定
//  予約サイト由来の「国籍」「希望言語」は誤りが多いため判定には一切使わない。
//  優先度：①手動上書き(mailLang) → ②かな漢字 → ③電話番号の国番号 → ④日本人名 → ⑤既定(en)
// ══════════════════════════════════════════════════════════

// 日本人の姓（ローマ字）。姓は名より判別力が高いため主判定に使う。
// 表記ゆれ（SATO/SATOH/SATOU 等）は _normJpRomaji_ で吸収するため代表形のみ登録。
var JP_SURNAMES_ = ('SATO,SUZUKI,TAKAHASHI,TANAKA,WATANABE,ITO,YAMAMOTO,NAKAMURA,KOBAYASHI,KATO,'+
'YOSHIDA,YAMADA,SASAKI,YAMAGUCHI,MATSUMOTO,INOUE,KIMURA,SHIMIZU,ABE,IKEDA,'+
'HASHIMOTO,YAMASHITA,ISHIKAWA,NAKAJIMA,MAEDA,FUJITA,OGAWA,GOTO,OKADA,HASEGAWA,'+
'MURAKAMI,KONDO,ISHII,SAITO,SAKAMOTO,ENDO,AOKI,FUJII,NISHIMURA,FUKUDA,'+
'OTA,MIURA,FUJIWARA,OKAMOTO,MATSUDA,NAKAGAWA,NAKANO,HARADA,ONO,TAMURA,'+
'TAKEUCHI,KANEKO,WADA,NAKAYAMA,ISHIDA,UEDA,MORITA,HARA,SHIBATA,SAKAI,'+
'KUDO,YOKOYAMA,MIYAZAKI,MIYAMOTO,UCHIDA,TAKAGI,ANDO,TANIGUCHI,MARUYAMA,IMAI,'+
'TAKADA,FUJIMOTO,TAKENAKA,MURAYAMA,MASUDA,KOJIMA,IWASAKI,KUBO,MATSUI,CHIBA,'+
'IWATA,SUGIYAMA,OTSUKA,HIRANO,KOIKE,HIRAI,NOGUCHI,MATSUO,KIKUCHI,YASUDA,'+
'SUGAWARA,HIRATA,OZAWA,NOMURA,KAWAKAMI,KAWAGUCHI,YOSHIKAWA,MORI,ARAI,HONDA,'+
'KAWASAKI,SHIMADA,YAMAZAKI,YOSHIMURA,NISHIDA,KATAYAMA,MIZUNO,HOSHINO,ICHIKAWA,ARAKI,'+
'KAWAMURA,NAKATA,MATSUOKA,OGURA,HATTORI,HIGUCHI,YOSHINO,KURODA,SAKURAI,NARITA,'+
'MIYATA,IIDA,TSUCHIYA,KAWANO,TERADA,NAKASHIMA,OSHIMA,UENO,SUGIMOTO,KUROKI,'+
'YAMANAKA,FURUKAWA,OIKAWA,TAKEDA,NAGAI,HAYASHI,KANDA,KITAMURA,YAMAUCHI,ASANO,'+
'MOCHIZUKI,NISHIYAMA,SHIRAISHI,OKUDA,TSUKAMOTO,HIROSE,KAWABATA,SAKUMA,TOMITA,ODA,'+
'HIRAYAMA,FUKUSHIMA,NAKAO,YOKOTA,KAWASHIMA,MATSUNAGA,SHINODA,TAKAYAMA,UMEDA,KANAZAWA,'+
'OTANI,OOTANI,KUBOTA,NODA,KOYAMA,MASUDA,ANDO,SEKINE,SHOJI,IGARASHI,'+
'KONO,KATO,MOMOSE,NEGISHI,AOYAMA,KOSAKA,KANEDA,NAGATA,SEKI,SHIRAI').split(',');

// 日本人の名（ローマ字）。KEN/ANNA/ERIKA/JOE/MARIA など海外でも一般的な綴りは
// 誤判定を防ぐため意図的に除外している（姓のマッチングを優先する方針）。
var JP_GIVEN_NAMES_ = ('TAITO,KENJI,YUKA,MIZUKI,HARUKA,AYAKA,TAKUMI,KAZUYA,SHOTA,YUKI,'+
'HIROSHI,TAKESHI,SATOSHI,TSUYOSHI,KAZUKI,DAIKI,SHOHEI,YUTA,KOSUKE,RYOTA,'+
'SHINJI,TETSUYA,NAOKI,TOMOYA,YUSUKE,KEISUKE,TAKAHIRO,MASASHI,HIDEKI,KATSUYA,'+
'NOBUYUKI,TOSHIYUKI,YOSHIHIRO,MASAYUKI,TAKAYUKI,KAZUHIRO,MITSURU,SUSUMU,MAKOTO,OSAMU,'+
'MINORU,ISAMU,MASARU,NOBORU,YUJI,KOJI,SHOJI,SACHIKO,YOSHIKO,KEIKO,'+
'MICHIKO,NORIKO,HIROKO,KUMIKO,TOMOKO,YUKIKO,NAOKO,MAYUMI,AYUMI,MEGUMI,'+
'HITOMI,SAORI,MISAKI,CHIHARU,CHIAKI,MADOKA,KAORI,YUKARI,AKANE,ASUKA,'+
'NATSUKI,TSUBASA,KAEDE,HINATA,SOTA,HARUTO,YAMATO,KENTA,RYUSEI,TATSUYA,'+
'MASAHIRO,KIYOSHI,TADASHI,YASUO,NOBUO,TERUO,KATSUMI,FUMIKO,ETSUKO,JUNKO,'+
'HINA,RENA,RIKO,MOMOKA,NANAMI,YUINA,KOTONE,ICHIKA').split(',');

// ローマ字の表記ゆれを吸収（長音: SATOH/SATOU→SATO, OHNO/OONO→ONO）
function _normJpRomaji_(s){
  var t=String(s||'').toUpperCase().replace(/[^A-Z]/g,'');
  t=t.replace(/OU/g,'O').replace(/OH/g,'O').replace(/UU/g,'U');
  t=t.replace(/([AEIOU])\1+/g,'$1');
  return t;
}
var _JP_SUR_SET_=null, _JP_GIV_SET_=null;
function _jpNameSets_(){
  if(!_JP_SUR_SET_){
    _JP_SUR_SET_={}; _JP_GIV_SET_={};
    JP_SURNAMES_.forEach(function(n){ var k=_normJpRomaji_(n); if(k)_JP_SUR_SET_[k]=true; });
    JP_GIVEN_NAMES_.forEach(function(n){ var k=_normJpRomaji_(n); if(k)_JP_GIV_SET_[k]=true; });
  }
  return {sur:_JP_SUR_SET_, giv:_JP_GIV_SET_};
}

// 【判定1】電話番号の国番号／国内局番形式が日本かどうか。
// 国番号なしの他国番号を誤検出しないよう、+81 は明示指定時のみ採用する。
function _isJapanesePhone_(phone){
  var s=String(phone||'').replace(/[\s().-]/g,'');
  if(!s)return false;
  if(/^(\+81|0081)/.test(s))return true;        // 国番号つき（+81…）
  var d=s.replace(/\D/g,'');
  if(/^0[789]0\d{8}$/.test(d))return true;      // 携帯 090/080/070（11桁）
  if(/^050\d{8}$/.test(d))return true;          // IP電話 050（11桁）
  if(/^0\d{9}$/.test(d))return true;            // 固定 03/06/045/0466 等（10桁）
  return false;
}

// 【判定2】氏名（ローマ字）が日本人名か。姓のマッチングを重視する。
function _isJapaneseName_(name){
  var raw=String(name||'').trim();
  if(!raw)return false;
  if(_hasJapaneseChars_(raw))return true;   // かな・漢字を含む＝日本語表記
  var sets=_jpNameSets_();
  var parts=raw.split(/[\s,]+/).filter(function(p){return p;});
  if(!parts.length)return false;
  var i;
  // ① 姓辞書と一致する語があれば日本人（姓は判別力が高い）
  for(i=0;i<parts.length;i++){ if(sets.sur[_normJpRomaji_(parts[i])])return true; }
  // ② 姓が一致しない場合のみ、日本特有の名を確認（辞書は保守的に限定）
  for(i=0;i<parts.length;i++){ if(sets.giv[_normJpRomaji_(parts[i])])return true; }
  return false;
}

// ひらがな・カタカナは日本語にしか存在しないため、最も確実な「日本語」の指標。
function _hasKana_(s){ return /[ぁ-ゖァ-ヺーｦ-ﾝ]/.test(String(s||'')); }

// 中国・韓国に特有の一文字姓（漢字）。日本人にも多い姓（林・高・金・石・田・安・武・江・向 等）は
// 誤判定を避けるため意図的に除外している。簡体字・繁体字の両方を登録。
var CN_KR_SURNAMES_ = ('李,王,张,張,刘,劉,陈,陳,杨,楊,黄,黃,赵,趙,吴,吳,周,徐,孙,孫,马,馬,朱,胡,郭,何,'+
'罗,羅,郑,鄭,梁,谢,謝,宋,唐,许,許,韩,韓,冯,馮,邓,鄧,曹,彭,曾,董,袁,潘,于,蒋,蔣,蔡,余,杜,'+
'叶,葉,程,苏,蘇,魏,吕,呂,丁,任,沈,姚,卢,盧,姜,崔,钟,鍾,谭,譚,陆,陸,汪,范,廖,贾,賈,夏,'+
'韦,韋,邹,鄒,孟,熊,秦,邱,尹,薛,段,雷,侯,龙,龍,史,陶,黎,贺,賀,顾,顧,郝,龚,龔,邵,万,萬,'+
'钱,錢,严,嚴,覃,莫,孔,汤,湯,洪,傅,蒙,冉,樊,温,溫,詹,关,關,焦,俞,阎,閻,章,鲁,魯,葛,伍,'+
'申,卓,单,單,包,计,計,强,強,祝,甄,曲,成,游,阳,陽,裴,席,卫,衛,查,鲍,鮑,霍,翁,隋,巫,童,'+
'朴,毛,戴,方,白,閔,민').split(',');

// 日本語では使われない簡体字（これを含めば中国語圏と断定できる）
var CN_SIMPLIFIED_ = ('张,刘,陈,杨,赵,吴,孙,马,罗,郑,谢,许,韩,冯,邓,蒋,苏,吕,卢,钟,谭,陆,贾,韦,'+
'邹,龙,贺,顾,龚,钱,严,汤,叶,义,华,丽,伟,军,静,敏,红,艳,燕,凤,凯,杰,涛,鹏,飞,宁,'+
'国,东,书,乐,买,亚,产,众,优,传,伤,债,倾,储,兰,关,兴,农,冲,决,况,减,凑,击,击').split(',');

var _CN_SUR_SET_=null,_CN_SIMP_SET_=null;
function _cnSets_(){
  if(!_CN_SUR_SET_){
    _CN_SUR_SET_={};_CN_SIMP_SET_={};
    CN_KR_SURNAMES_.forEach(function(c){ if(c)_CN_SUR_SET_[c]=true; });
    CN_SIMPLIFIED_.forEach(function(c){ if(c)_CN_SIMP_SET_[c]=true; });
  }
  return {sur:_CN_SUR_SET_,simp:_CN_SIMP_SET_};
}

// 中国語圏・韓国語圏の氏名か。漢字は日本語と同じUnicode領域のため、
// 「漢字を含む＝日本語」とすると中国人名まで日本語と誤判定されるのを防ぐ。
function _isCjkNonJapaneseName_(name){
  var s=String(name||'').replace(/[\s,]/g,'');
  if(!s)return false;
  if(_hasKana_(s))return false;                 // かなを含めば日本語
  var sets=_cnSets_(),k;
  for(k=0;k<s.length;k++){ if(sets.simp[s.charAt(k)])return true; }  // 簡体字を含む
  // 姓は先頭または末尾に置かれる（「李 春明」「彩凛 李」の両順に対応）
  if(sets.sur[s.charAt(0)])return true;
  if(sets.sur[s.charAt(s.length-1)])return true;
  return false;
}

// 【判定2】住所による判定 ─────────────────────────────────
// 都道府県名（漢字・ローマ字）／郵便番号／市区町村+番地 のいずれかがあれば日本国内住所とみなす。
// 予約サイトが国名を住所へ連結するケース（例:「日本bangkok30 08 Prudential Tower…」）が
// あるため、「日本」「Japan」という語だけでは日本国内と判定しない。
var JP_PREFS_KANJI_ = ('北海道,青森県,岩手県,宮城県,秋田県,山形県,福島県,茨城県,栃木県,群馬県,'+
'埼玉県,千葉県,東京都,神奈川県,新潟県,富山県,石川県,福井県,山梨県,長野県,'+
'岐阜県,静岡県,愛知県,三重県,滋賀県,京都府,大阪府,兵庫県,奈良県,和歌山県,'+
'鳥取県,島根県,岡山県,広島県,山口県,徳島県,香川県,愛媛県,高知県,福岡県,'+
'佐賀県,長崎県,熊本県,大分県,宮崎県,鹿児島県,沖縄県').split(',');
var JP_PREFS_ROMAJI_ = ('HOKKAIDO,AOMORI,IWATE,MIYAGI,AKITA,YAMAGATA,FUKUSHIMA,IBARAKI,TOCHIGI,GUNMA,'+
'SAITAMA,CHIBA,TOKYO,KANAGAWA,NIIGATA,TOYAMA,ISHIKAWA,FUKUI,YAMANASHI,NAGANO,'+
'GIFU,SHIZUOKA,AICHI,MIE,SHIGA,KYOTO,OSAKA,HYOGO,NARA,WAKAYAMA,'+
'TOTTORI,SHIMANE,OKAYAMA,HIROSHIMA,YAMAGUCHI,TOKUSHIMA,KAGAWA,EHIME,KOCHI,FUKUOKA,'+
'SAGA,NAGASAKI,KUMAMOTO,OITA,MIYAZAKI,KAGOSHIMA,OKINAWA').split(',');

function _isJapaneseAddress_(addr){
  var s=String(addr||'').trim();
  if(!s)return false;
  var i;
  for(i=0;i<JP_PREFS_KANJI_.length;i++){ if(s.indexOf(JP_PREFS_KANJI_[i])>=0)return true; }
  if(/〒\s*\d{3}[-ー－]?\d{4}/.test(s))return true;           // 郵便番号（〒付き）
  // 漢字・かな表記の住所：市区町村＋数字、または丁目/番地/字
  if(_hasKana_(s)||_hasJapaneseChars_(s)){
    if(/[市区町村郡]/.test(s)&&/[0-9０-９一二三四五六七八九十]/.test(s))return true;
    if(/丁目|番地|大字|字/.test(s))return true;
  }
  // ローマ字住所：都道府県名を語として含む（KYOTO-SHI 等の連結も許容）
  var u=s.toUpperCase();
  for(i=0;i<JP_PREFS_ROMAJI_.length;i++){
    var pref=JP_PREFS_ROMAJI_[i];
    if(new RegExp('(^|[^A-Z])'+pref+'([^A-Z]|$)').test(u))return true;
  }
  if(/\b(SHI|KU|CHO|MACHI|GUN)\b/.test(u)&&/\d/.test(u))return true; // …-shi / …-ku 等
  return false;
}

function _mailLang_(g){
  if(!g)return 'en';
  // 手動上書きが最優先（自動判定が誤っていた場合の救済）
  var manual=String(g.mailLang||'').trim();
  if(manual)return manual;

  // 【判定1】宿泊者名・予約者名による「日本人名」判定
  //  中国・韓国に特有の姓／簡体字を含む場合は、住所が日本国内でも英語で確定させる。
  //  （日本在住で日本語を読める方は予約詳細の「送信言語」で個別に上書きする）
  var name=String(g.name||'');
  if(_isCjkNonJapaneseName_(name))return 'en';
  if(_hasKana_(name))return 'ja';            // かな＝日本語で確定
  if(_hasJapaneseChars_(name))return 'ja';   // 漢字（中韓の姓は上で除外済み）
  if(_isJapaneseName_(name))return 'ja';     // ローマ字の日本人姓名（辞書照合）

  // 【判定2】住所による判定
  if(_isJapaneseAddress_(g.address))return 'ja';

  // 【判定3】電話番号の国番号による判定
  if(_isJapanesePhone_(g.phone))return 'ja';

  return 'en';
}
function _roomLangKey_(lang){ return lang==='zh'?'zh-CN':lang; }
function _roomNo_(data,roomId){ var r=(data.rooms||[]).filter(function(x){return String(x.id)===String(roomId);})[0]; return r?(r.no||String(roomId)):String(roomId); }
function _roomType_(data,roomId){ var r=(data.rooms||[]).filter(function(x){return String(x.id)===String(roomId);})[0]; return r?(r.type||''):''; }
function _roomLangObj_(data,roomId,lang){ var rs=(data.roomSettings||{})[roomId]; if(!rs)return {}; var L=rs.languages||{}; return L[_roomLangKey_(lang)]||L.ja||{}; }
function _keycode_(data,roomId){ var rs=(data.roomSettings||{})[roomId]; return rs?(rs.keycode||''):''; }

// ── 部屋タイプ別メールテンプレート ──────────────────────────
// guestDataキー "m:roomId:d" / "y:m:roomId:d" 両形式からroomIdを取り出す
function _mailRoomId_(key){
  var p=String(key).split(':');
  return p.length===4 ? p[2] : p[1];
}
// ── 部屋タイプ判定ルール（唯一の権威ソース）──────────────────────────────
// PMS(メール/タブレット表示)・チェックインアプリ・GAS で重複していた判定ロジックを
// ここに一元化し、doGet 応答に roomTypeRules として含めて全クライアントへ配布する（レビュー#12）。
// 仕様変更時はこの ROOM_TYPE_RULES_ を編集して再デプロイするだけで全画面へ反映される。
// rules は順序付きリスト：先頭から順に、指定された全条件を満たした最初のルールの key を採用。
//   groupEquals … group が完全一致 / groupStartsWith … group が前方一致
//   groupContains … group が部分一致 / typeContains … type が部分一致
// ※本館個室はダブル/ツインに分割したため、group ではなく type 名（ツイン有無）で判定する
var ROOM_TYPE_RULES_ = {
  version: 1,
  rules: [
    { groupStartsWith:'本館', groupContains:'個室', typeContains:'ツイン', key:'honkan_twin' },
    { groupStartsWith:'本館', groupContains:'個室', key:'honkan_double' },
    { groupEquals:'本館−男女混合ドミトリー', key:'honkan_dormitory' },
    { groupEquals:'ANNEX−個室', key:'annex_private' },
    { groupEquals:'ANNEX−ドミトリー', key:'annex_dormitory' },
    { groupEquals:'アパートメント−Southern Court', key:'apartment' },
    { groupEquals:'Sea Breeze 鎌倉', key:'sb_kamakura' },
    { groupEquals:'Sea Breeze 三浦', key:'sb_miura' },
    { groupStartsWith:'Sea Breeze', groupContains:'三浦', key:'sb_miura' },
    { groupStartsWith:'Sea Breeze', key:'sb_kamakura' },
    { groupStartsWith:'アパートメント', key:'apartment' },
    { groupStartsWith:'ANNEX', groupContains:'個室', key:'annex_private' },
    { groupStartsWith:'ANNEX', key:'annex_dormitory' },
    { groupStartsWith:'本館', key:'honkan_dormitory' } // 本館の非個室=ドミトリー
  ],
  // 未移行データ向けフォールバック：ダブル/ツインが空なら旧キー（honkan_queen→honkan_private）を参照
  fallback: { honkan_double:['honkan_queen','honkan_private'], honkan_twin:['honkan_queen','honkan_private'] }
};
// 汎用エバリュエータ：room と rules から部屋タイプキーを求める（全クライアント共通仕様）
function _roomTypeKeyByRules_(room, rules){
  if(!room)return null;
  var g=String(room.group||''), ty=String(room.type||'');
  var list=(rules&&rules.rules)||[];
  for(var i=0;i<list.length;i++){
    var r=list[i];
    if(r.groupEquals!=null && g!==r.groupEquals)continue;
    if(r.groupStartsWith!=null && g.indexOf(r.groupStartsWith)!==0)continue;
    if(r.groupContains!=null && g.indexOf(r.groupContains)<0)continue;
    if(r.typeContains!=null && ty.indexOf(r.typeContains)<0)continue;
    return r.key;
  }
  return null;
}
// 互換エイリアス：既存参照（テンプレート解決）はフォールバック表をそのまま利用
var MAIL_RT_FALLBACK_ = ROOM_TYPE_RULES_.fallback;
function _mailRoomTypeKey_(data, roomId){
  var r=(data.rooms||[]).filter(function(x){return String(x.id)===String(roomId);})[0];
  return _roomTypeKeyByRules_(r, ROOM_TYPE_RULES_);
}
// テンプレート解決：部屋タイプ×言語 → 同部屋タイプの日本語 → 旧部屋タイプ(honkan_private等) → 旧構造（言語→日本語）の順でフォールバック。
// 本文が全て空なら null（＝送信スキップ）。件名・本文・添付は同じ言語ソースから一貫して取得する。
function _mailResolveTpl_(cfg, rtKey, lang){
  var cands=[];
  var rt=(cfg.roomTypes && rtKey) ? cfg.roomTypes[rtKey] : null;
  if(rt){ cands.push({src:rt,l:lang}); if(lang!=='ja')cands.push({src:rt,l:'ja'}); }
  // 未移行データ向け：旧部屋タイプキーへフォールバック
  var fbKeys=(rtKey && MAIL_RT_FALLBACK_[rtKey])||[];
  fbKeys.forEach(function(fk){
    var frt=cfg.roomTypes && cfg.roomTypes[fk];
    if(frt){ cands.push({src:frt,l:lang}); if(lang!=='ja')cands.push({src:frt,l:'ja'}); }
  });
  cands.push({src:cfg,l:lang}); if(lang!=='ja')cands.push({src:cfg,l:'ja'});
  for(var i=0;i<cands.length;i++){
    var s=cands[i].src, l=cands[i].l;
    var body=(s.body&&s.body[l])||'';
    var subject=(s.subject&&(s.subject[l]||s.subject.ja))||'';
    // 【重要】件名と本文の両方が入力されている候補だけを採用する。
    // 以前は本文だけで判定していたため、件名が未入力のテンプレートがそのまま
    // 返り、件名が空のまま送信されていた（送信側で '(no subject)' に置換）。
    // 空白・改行だけの入力も未設定として扱い、次の候補へフォールバックする。
    if(String(body).trim() && String(subject).trim()){
      return {
        subject:subject,
        body:body,
        attachments:(s.attachments&&s.attachments[l])||[],
        lang:l
      };
    }
  }
  return null;
}

// キー "m:roomId:d"（年なし）→ 今日に最も近い年で Date を構築
// データキー解析（PMS parseKey と同一仕様）：
//  3要素 "m:r:d"   → 2026年（gk が year===2026 のとき年を省略する仕様）
//  4要素 "y:m:r:d" → 年付き（2027年以降）
function _parseKey_(key){
  var p=String(key).split(':').map(function(x){return parseInt(x);});
  return p.length===4 ? {y:p[0],m:p[1],r:p[2],d:p[3]} : {y:2026,m:p[0],r:p[1],d:p[2]};
}
// 氏名照合用の正規化：全角英数→半角、空白（半角・全角）除去、小文字化。
// OTA由来の表記ゆれ（"YAMADA TARO" / "ｙａｍａｄａ　ｔａｒｏ" 等）を吸収する。
function _normNameForSearch_(s){
  s = String(s == null ? '' : s);
  s = s.replace(/[Ａ-Ｚａ-ｚ０-９]/g, function(c){ return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); });
  s = s.replace(/[\s　]/g, '');
  return s.toLowerCase();
}
// 年・月・日から正しいキー文字列を生成（PMS gk と同一仕様。月末跨ぎはDateで正規化）
function _gk_(m,r,d,y){
  var dt=new Date(y,m-1,d); y=dt.getFullYear(); m=dt.getMonth()+1; d=dt.getDate();
  return y===2026 ? (m+':'+r+':'+d) : (y+':'+m+':'+r+':'+d);
}
function _keyToDate_(key){
  var pk=_parseKey_(key);
  if(isNaN(pk.m)||isNaN(pk.d)||isNaN(pk.y))return null;
  return new Date(pk.y, pk.m-1, pk.d);   // 年はキーから確定（2026形式は2026年）
}
function _fmtDate_(dt){ if(!dt)return ''; var p=function(n){return String(n).padStart(2,'0');}; return dt.getFullYear()+'-'+p(dt.getMonth()+1)+'-'+p(dt.getDate()); }
function _dayStart_(dt){ return new Date(dt.getFullYear(),dt.getMonth(),dt.getDate()).getTime(); }

// アンカー（予約開始）レコードから泊数を数えてチェックアウト日を算出（月末・年末跨ぎ対応）
function _checkoutDate_(guestData, key, g){
  var pk=_parseKey_(key); var roomId=pk.r; var nights=1;
  var base=new Date(pk.y, pk.m-1, pk.d);
  while(true){
    var nd=new Date(base.getFullYear(), base.getMonth(), base.getDate()+nights);
    var nk=_gk_(nd.getMonth()+1, roomId, nd.getDate(), nd.getFullYear());
    var ng=guestData[nk];
    if(!ng)break;
    if(ng.charter&&ng.charterAnchor)break;
    if(!ng.cont&&!ng.charter)break;
    nights++;
    if(nights>60)break;
  }
  var ci=_keyToDate_(key); if(!ci)return null;
  return new Date(ci.getFullYear(),ci.getMonth(),ci.getDate()+nights);
}

// 差し込みキーワード置換
function _mailRender_(text, ctx){
  if(!text)return '';
  return String(text).replace(/\[([^\]]+)\]/g, function(_,kw){ return (ctx[kw]!==undefined&&ctx[kw]!==null)?String(ctx[kw]):('['+kw+']'); });
}
function _mailCtx_(data, key, g, lang){
  var roomId=String(key).split(':')[1];
  var ci=_keyToDate_(key), co=_checkoutDate_(data.guestData||{}, key, g);
  var Lo=_roomLangObj_(data,roomId,lang);
  var rs=(data.roomSettings||{})[roomId]||{};   // 部屋設定（施設情報・備考など建物単位の情報）
  var url=g.checkinUrl || (g.reservationId? ('https://enoshimaguesthouse-crypto.github.io/checkin-app/checkin-app.html?reservationId='+encodeURIComponent(g.reservationId)) : '');
  return {
    // 氏名・予約IDが正式名称。代表者名・予約番号は旧テンプレート互換のため同値を残す
    '氏名': g.name||'',
    '代表者名': g.name||'',
    '予約ID': g.reservationId||'',
    '予約番号': g.reservationId||'',
    '部屋タイプ名': _roomType_(data,roomId),
    '部屋番号': _roomNo_(data,roomId),
    // 玄関暗証番号（=keycode）：既存の[鍵番号][チェックインコード]と同一値で後方互換を維持
    '鍵番号': _keycode_(data,roomId),
    'チェックインコード': _keycode_(data,roomId),
    '玄関暗証番号': _keycode_(data,roomId),
    '部屋暗証番号': rs.roomCode||'',
    '施設名': rs.facilityName||'',
    '物件名': Lo.roomName||'',
    '電話番号': rs.phone||'',
    '住所': rs.address||'',
    'WiFiSSID': rs.wifiSsid||'',
    'WiFiパスワード': rs.wifiPass||'',
    'チェックイン案内URL': rs.checkinGuideUrl||'',
    '入室案内': Lo.guideText||'',
    '備考1': rs.note1||'',
    '備考2': rs.note2||'',
    '備考3': rs.note3||'',
    'チェックインURL': url,
    'チェックイン日': _fmtDate_(ci),
    'チェックアウト日': _fmtDate_(co)
  };
}

// 添付（Drive ID→Blob）。失敗は黙ってスキップ。
function _mailAttachBlobs_(list){
  var out=[];
  (list||[]).forEach(function(a){ try{ if(a&&a.id)out.push(DriveApp.getFileById(a.id).getBlob()); }catch(e){} });
  return out;
}
// メール用QRの中身（QRに格納する文字列）。
// 【変更】以前はチェックインアプリのURLを入れていたため、お客様が個人の
// スマートフォンの標準カメラで読み取るとブラウザでアプリが開いてしまっていた。
// 予約IDの文字列だけを入れることで、読み取ってもURLは開かない。
// 店舗タブレット側は extractReservationId() が数字のみのQRに元から対応しており、
// 手入力と同じ予約検索処理へ渡されるため、読み取り後の流れは変わらない。
// 先頭ゼロを落とさないよう、数値化せず文字列のまま扱う。
function _mailQrPayload_(g){
  if(!g)return '';
  // 複数部屋予約は共通チェックインID(groupId)を入れる。
  // どの子予約のメールから読み取っても同じグループが特定でき、
  // 1回の手続きで全部屋をチェックインできるようにするため。
  if(g.groupId!=null && String(g.groupId).trim()) return String(g.groupId).trim();
  return g.reservationId!=null ? String(g.reservationId).trim() : '';
}
// QR画像Blob（外部API・画像サイズ等は変更なし。格納する文字列だけを変更）
function _mailQrBlob_(payload){
  try{ if(!payload)return null;
    var resp=UrlFetchApp.fetch('https://api.qrserver.com/v1/create-qr-code/?size=400x400&margin=10&data='+encodeURIComponent(payload));
    return resp.getBlob().setName('checkin_qr.png');
  }catch(e){ return null; }
}

// ── チェックインコード送信メール：QR・予約IDをファーストビューに配置するHTMLカード ──
// ラベルの多言語対応（mailSettingsの言語キー ja/en/zh/ko に対応）
var MAIL_QR_CARD_LABELS_ = {
  ja: { qr:'チェックインQRコード', id:'予約ID', property:'物件名', address:'住所', pin:'玄関：暗証番号' },
  en: { qr:'Check-in QR Code',   id:'Check-in Code', property:'Property', address:'Address', pin:'Entrance PIN / 玄関暗証番号' },
  zh: { qr:'入住二维码',          id:'入住代码', property:'物件名称', address:'地址', pin:'门禁密码 / 玄関暗証番号' },
  ko: { qr:'체크인 QR 코드',      id:'체크인 코드', property:'물건명', address:'주소', pin:'현관 비밀번호 / 玄関暗証番号' }
};
function _escapeHtml_(s){
  return String(s==null?'':s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
// 既存のプレーンテキスト本文はそのまま、改行のみ<br>に変換して続ける（本文内容・変数は変更しない）
function _plainToHtml_(text){
  return _escapeHtml_(text).replace(/\r\n|\r|\n/g,'<br>');
}
// 物件情報カード（②）：白背景・薄グレー枠線・角丸10px・中央寄せ・max-width400px
function _mailPropertyCardHtml_(L, propertyName, address){
  return ''
    +'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>'
      +'<td align="center">'
        +'<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:90%;max-width:400px;background-color:#FFFFFF;border:1px solid #D9D9D9;border-radius:10px;">'
          +'<tr><td align="center" style="padding:18px 20px;">'
            +'<div style="font-size:11px;color:#8a8a8a;font-family:Arial,Helvetica,sans-serif;margin-bottom:4px;">'+_escapeHtml_(L.property)+'</div>'
            +'<div style="font-size:16px;font-weight:700;color:#1a5276;font-family:Arial,Helvetica,sans-serif;margin-bottom:12px;">'+_escapeHtml_(propertyName)+'</div>'
            +'<div style="font-size:11px;color:#8a8a8a;font-family:Arial,Helvetica,sans-serif;margin-bottom:4px;">'+_escapeHtml_(L.address)+'</div>'
            +'<div style="font-size:14px;color:#2c3e50;font-family:Arial,Helvetica,sans-serif;">'+_escapeHtml_(address)+'</div>'
          +'</td></tr>'
        +'</table>'
      +'</td>'
    +'</tr></table>';
}
// 玄関暗証番号カード（③）：薄灰背景(#F7F7F7)・薄グレー枠線・角丸10px・中央寄せ・数字を大きく強調
function _mailPinCardHtml_(L, pin){
  return ''
    +'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>'
      +'<td align="center">'
        +'<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:90%;max-width:400px;background-color:#F7F7F7;border:1px solid #D9D9D9;border-radius:10px;">'
          +'<tr><td align="center" style="padding:16px 20px;">'
            +'<div style="font-size:12px;color:#5a5a5a;font-family:Arial,Helvetica,sans-serif;margin-bottom:6px;">'+_escapeHtml_(L.pin)+'</div>'
            +'<div style="font-size:22px;font-weight:bold;letter-spacing:2px;color:#1a5276;font-family:Arial,Helvetica,sans-serif;">'+_escapeHtml_(pin)+'</div>'
          +'</td></tr>'
        +'</table>'
      +'</td>'
    +'</tr></table>';
}
// カード間の余白（marginではなく高さを持つ空行で確実にスペースを作る：Gmail/Outlook対応）
function _mailSpacerHtml_(px){
  return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td height="'+px+'" style="height:'+px+'px;line-height:'+px+'px;font-size:0;">&nbsp;</td></tr></table>';
}
// QR＋予約IDカード＋物件情報カード＋玄関暗証番号カード＋既存本文を1通のHTMLメールとして組み立てる。
// テーブルレイアウト＋インラインCSSのみ使用（Gmail/Yahoo/Outlook/Apple Mail対応）。
// QR画像はcid参照（inlineImagesでGmailApp.sendEmailに渡す）。
// 配色：PMS本体と同じ「湘南ビーチハウス」トーン（--ocean #1a5276 / --ocean-light #d6eaf8 / --sand #fdfaf5）。
function _mailQrCardHtml_(cid, resId, lang, bodyPlain, propertyName, address, pin){
  var L = MAIL_QR_CARD_LABELS_[lang] || MAIL_QR_CARD_LABELS_.ja;
  var bodyHtml = _plainToHtml_(bodyPlain);
  return ''
    // 全体背景：CSSグラデーションは使わず、行ごとのbgcolor属性で「海→波打ち際→砂浜」を表現
    // （bgcolor属性はOutlook/Gmail/Yahoo/Apple Mailすべてで確実に効くため、gradientより安全）
    +'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">'
    // 深海カラーのヘッダーバー（施設名、白文字）
    +'<tr><td align="center" bgcolor="#1a5276" style="background-color:#1a5276;padding:22px 12px;">'
      +'<div style="font-size:20px;font-weight:700;color:#ffffff;font-family:Arial,Helvetica,sans-serif;letter-spacing:1px;">'
        +'江ノ島ゲストハウス134'
      +'</div>'
    +'</td></tr>'
    // 海泡カラーの帯：QR・予約IDカードを中央配置
    +'<tr><td align="center" bgcolor="#d6eaf8" style="background-color:#d6eaf8;padding:24px 12px;">'
      +'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:420px;background-color:#ffffff;border:1px solid #BFE1F2;border-radius:12px;">'
        +'<tr><td style="background-color:#45b39d;height:6px;line-height:6px;font-size:0;border-radius:12px 12px 0 0;">&nbsp;</td></tr>'
        +'<tr><td align="center" style="padding:24px;">'
          // QRコード：親tdに強制白背景（ダークモードでの反転・視認性低下を防止）
          +'<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr>'
            +'<td align="center" bgcolor="#ffffff" style="background-color:#ffffff;padding:0 0 16px 0;">'
              +'<img src="cid:'+cid+'" width="260" alt="QR" style="display:block;width:70%;max-width:260px;height:auto;background-color:#ffffff;border:0;">'
            +'</td>'
          +'</tr></table>'
          +'<div style="font-size:13px;color:#2c3e50;font-family:Arial,Helvetica,sans-serif;margin-bottom:20px;">'+_escapeHtml_(L.qr)+'</div>'
          // 予約ID：海泡色（ocean-light）背景＋枠線で強調
          +'<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr>'
            +'<td align="center" bgcolor="#d6eaf8" style="background-color:#d6eaf8;border:1px solid #9CCDEA;border-radius:8px;padding:14px 10px;">'
              +'<div style="font-size:12px;color:#1a5276;font-family:Arial,Helvetica,sans-serif;margin-bottom:4px;">'+_escapeHtml_(L.id)+'</div>'
              +'<div style="font-size:34px;font-weight:700;letter-spacing:4px;color:#1a5276;font-family:Arial,Helvetica,sans-serif;">'+_escapeHtml_(resId)+'</div>'
            +'</td>'
          +'</tr></table>'
        +'</td></tr>'
      +'</table>'
      +_mailSpacerHtml_(18)
      // ② 物件情報カード（物件名・住所）
      +_mailPropertyCardHtml_(L, propertyName, address)
      +_mailSpacerHtml_(15)
      // ③ 玄関暗証番号カード
      +_mailPinCardHtml_(L, pin)
    +'</td></tr>'
    +'<tr><td align="center" style="padding:0 12px 4px;background-color:#fdfaf5;">'
      +'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;">'
        +'<tr><td style="font-size:14px;line-height:1.7;color:#2c3e50;font-family:Arial,Helvetica,sans-serif;text-align:left;padding-top:20px;">'+bodyHtml+'</td></tr>'
      +'</table>'
    +'</td></tr>'
    +'<tr><td align="center" style="background-color:#fdfaf5;padding:8px 12px 20px;">'
      +'<div style="font-size:11px;color:#7f8c8d;font-family:Arial,Helvetica,sans-serif;">Enoshima Guesthouse 134</div>'
    +'</td></tr>'
    +'</table>';
}

// 1通組み立て＆送信（toが空なら送らない）
function _mailSendOne_(data, key, g, gkey, mailKey, cfg, opts){
  opts=opts||{};
  var lang=opts.lang || _mailLang_(g);  // opts.lang で言語上書き可能
  var to=opts.forceTo || (g.email||'').trim();
  if(!to)return {skipped:'no-email'};
  var ctx=_mailCtx_(data, gkey, g, lang);
  // 部屋タイプ×言語のテンプレートを解決（空ならフォールバック、全て空なら送信スキップ）
  var rtKey=_mailRoomTypeKey_(data, _mailRoomId_(gkey));
  // ★施設ガード：設定で送信対象から外された施設へは、テンプレートの有無に
  //   かかわらず送らない（共通テンプレートへのフォールバックも行わない）。
  if(!opts.ignoreRoomTypeGuard && !_mailRoomTypeAllowed_(_msCfg_(data), rtKey)){
    return {skipped:'room-type-disabled', roomType:rtKey||'unknown'};
  }
  var tpl=_mailResolveTpl_(cfg, rtKey, lang);
  if(!tpl)return {skipped:'no-template', roomType:rtKey||'unknown'};
  var subject=_mailRender_(tpl.subject, ctx);
  var body=_mailRender_(tpl.body, ctx);
  var atts=_mailAttachBlobs_(tpl.attachments);
  // チェックインコード送信メールのみ：QRをcidインライン画像にしてQR＋予約IDのカードをファーストビューに配置
  var htmlBody=null, inlineImages=null;
  if(mailKey==='checkinCode' && cfg.qr){
    var qb=_mailQrBlob_(_mailQrPayload_(g));
    if(qb){
      var cid='qr_code_'+(g.reservationId||gkey);
      inlineImages={}; inlineImages[cid]=qb;
      htmlBody=_mailQrCardHtml_(cid, ctx['予約番号']||g.reservationId||'', lang, body,
        ctx['施設名']||'', ctx['住所']||'', ctx['玄関暗証番号']||'');
    }
    // QR取得失敗時はhtmlBody=nullのままプレーンテキストのみ送信（既存のフォールバック挙動を維持）
  }
  // ★送信直前の最終チェック：差し込み後の件名・本文が空なら絶対に送らない。
  // テンプレート解決時にも確認しているが、差し込みキーワードの置換結果が空に
  // なる場合もあるため、Gmail APIを呼ぶ直前でもう一度確認する。
  // 以前はここで subject が空でも '(no subject)' を件名にして送信していた。
  if(!String(subject||'').trim() || !String(body||'').trim()){
    Logger.log('自動メール送信をスキップ：件名または本文が未設定 ('+mailKey+' / '+(rtKey||'unknown')+' / '+lang+')');
    return {skipped:'empty-subject-or-body', roomType:rtKey||'unknown', lang:lang};
  }
  if(opts.dryRun)return {to:to,subject:subject,bodyLen:body.length,attachments:atts.length,lang:lang,htmlBody:!!htmlBody};
  var mailOptions={ attachments:atts, name:'江ノ島ゲストハウス134' };
  if(htmlBody){ mailOptions.htmlBody=htmlBody; mailOptions.inlineImages=inlineImages; }
  GmailApp.sendEmail(to, subject, body, mailOptions);
  return {sent:true,to:to};
}

// 既存予約を「送信済み」として記録（過去分の一斉送信を防止）。有効化の直前に1回実行。
// 既存予約へ「予約作成時メール」が遡って一斉送信されるのを防ぐ。
// 【重要】封じるのは reservationCreated だけにする。
//   予約作成時メールは「実際に予約が作られた瞬間」に送るべきもので、
//   既存予約に対して再開日を理由に送ってはいけない。予約データには作成日時が
//   無いため、既存予約へ送信済みフラグを立てて恒久的に対象外にする。
//   一方 checkinCode / checkin / checkout は、既存予約でも設定された
//   送信タイミングが到来すれば送る必要があるためフラグを立てない
//   （これらはチェックアウト日ガードと各種別の条件で保護される）。
// ── 手動送信済みの予約を自動送信の対象から外す（スポット作業用）──────
// 自動配信を開始した日に「すでに手動でQR・予約IDメールを送った当日チェックイン分」が
// 直前予約として一斉送信されるのを防ぐための関数。
//   SUPPRESS_TARGET_YMD : 対象とするチェックイン日（日本時間）。誤実行防止のため
//                         この日付のチェックイン分だけを操作する。
//   SUPPRESS_KEEP_IDS   : 自動送信を残す予約ID（ここに挙げた予約は手を付けない）。
// 実行順：previewSuppressCheckinCode() で対象を確認 → suppressCheckinCode() で確定。
var SUPPRESS_TARGET_YMD = '2026-10-06';
var SUPPRESS_KEEP_IDS   = ['30008'];   // KIRAKAMI HARUKI は自動送信する

// 対象の抽出（送信済みフラグを立てる前の確認用。データは変更しない）
function _suppressTargets_(data){
  var gd=data.guestData||{}, out=[];
  Object.keys(gd).forEach(function(k){
    var g=gd[k];
    if(!g||g.cont)return; if(g.charter&&!g.charterAnchor)return;
    var ci=_keyToDate_(k); if(!ci)return;
    if(_ymdOf_(ci)!==SUPPRESS_TARGET_YMD)return;              // 指定日のチェックインのみ
    if(g.mailSent && g.mailSent.checkinCode)return;            // すでに送信済み/記録済みは対象外
    if(!(g.email||'').trim())return;                           // メールアドレスが無い予約は
                                                               // そもそも送信されないため記録しない
    var rid=String(g.reservationId||'');
    if(SUPPRESS_KEEP_IDS.indexOf(rid)>=0)return;               // 残す予約は対象外
    out.push({key:k, id:rid, name:g.name||'', email:(g.email||'').trim(), checkin:_ymdOf_(ci)});
  });
  return out;
}
function previewSuppressCheckinCode(){
  var data=_mailLoad_();
  var t=_suppressTargets_(data);
  var L=['── 自動送信を止める対象（確認のみ・まだ変更していません）──',
    '対象チェックイン日: '+SUPPRESS_TARGET_YMD,
    '自動送信を残す予約ID: '+(SUPPRESS_KEEP_IDS.join(', ')||'（なし）'),
    '対象: '+t.length+' 件',''];
  t.forEach(function(r){ L.push([r.id, r.name, r.email, 'IN '+r.checkin].join(' | ')); });
  var text=L.join('\n'); Logger.log(text); return text;
}
function suppressCheckinCode(){
  var data=_mailLoad_();
  var t=_suppressTargets_(data);
  if(!t.length){ var m='対象がありません（すでに処理済みか、該当するチェックインがありません）'; Logger.log(m); return m; }
  var stamp='manual-sent:'+new Date().toISOString();
  var gd=data.guestData||{};
  t.forEach(function(r){ var g=gd[r.key]; g.mailSent=g.mailSent||{}; g.mailSent.checkinCode=stamp; });
  _mailSave_(data);
  var msg='QR・予約IDメールの自動送信を '+t.length+' 件停止しました（手動送信済みとして記録）。\n'
        + '残した予約ID: '+(SUPPRESS_KEEP_IDS.join(', ')||'（なし）')+'\n'
        + t.map(function(r){return '  '+r.id+' '+r.name;}).join('\n');
  Logger.log(msg);
  return msg;
}

function primeMailFlags(){
  var data=_mailLoad_(); var gd=data.guestData||{}; var n=0; var stamp='primed:'+new Date().toISOString();
  Object.keys(gd).forEach(function(k){
    var g=gd[k]; if(!g||g.cont)return; if(g.charter&&!g.charterAnchor)return;
    g.mailSent=g.mailSent||{};
    if(!g.mailSent.reservationCreated)g.mailSent.reservationCreated=stamp;
    n++;
  });
  _mailSave_(data);
  PropertiesService.getScriptProperties().setProperty('MAIL_PRIMED','yes'); // 安全ロック解除
  return '既存予約 '+n+' 件の「予約作成時メール」を送信済み扱いにしました'
       + '（安全ロック解除。今後作成される新規予約のみ予約作成時メールの対象になります）';
}

// ── テスト用ラッパー（GASエディタの「実行」から選んで実行。引数不要）──
function test_checkinCodeMail(){ var r=sendTestMailToSelf('checkinCode'); Logger.log(r); return r; }
function test_reservationCreatedMail(){ var r=sendTestMailToSelf('reservationCreated'); Logger.log(r); return r; }
function test_checkinMail(){ var r=sendTestMailToSelf('checkin'); Logger.log(r); return r; }
function test_checkoutMail(){ var r=sendTestMailToSelf('checkout'); Logger.log(r); return r; }

// 自分宛テスト送信：各メール種別を所有者アドレスへ（実ゲストには送らない）
function sendTestMailToSelf(mailKey, lang){
  var data=_mailLoad_(); var ms=_msCfg_(data); var cfg=ms[mailKey];
  if(!cfg)return 'メール種別が見つかりません: '+mailKey;
  var gd=data.guestData||{};
  // emailを持つ実予約を1件サンプルに（無ければダミー）
  var sample=null, skey=null;
  Object.keys(gd).some(function(k){ var g=gd[k]; if(g&&!g.cont&&(g.email||g.reservationId)){ sample=g; skey=k; return true; } return false; });
  if(!sample){ sample={name:'テスト 太郎',reservationId:'00000',email:_mailOwner_(),nat:'日本'}; skey=(new Date().getMonth()+1)+':0:1'; gd[skey]=sample; }
  var res=_mailSendOne_(data, mailKey, sample, skey, mailKey, cfg, {forceTo:_mailOwner_()});
  return 'テスト送信: '+mailKey+' → '+_mailOwner_()+' / '+JSON.stringify(res);
}

// 診断：なぜ送られないかを調べる（GASエディタから実行し、実行ログ/戻り値を確認）
function diagnoseMail(){
  var L=[];
  var props=PropertiesService.getScriptProperties();
  L.push('MAIL_AUTOSEND = '+(props.getProperty('MAIL_AUTOSEND')||'(未設定=送信されません)'));
  L.push('MAIL_PRIMED = '+(props.getProperty('MAIL_PRIMED')||'(未=primeMailFlags未実行のため送信ロック中)'));
  var trigs=ScriptApp.getProjectTriggers().filter(function(t){return t.getHandlerFunction()==='runAutoMails';});
  L.push('runAutoMails トリガー = '+trigs.length+' 件'+(trigs.length?'':'（未設置）'));
  L.push('送信元(所有者) = '+_mailOwner_());
  var data=_mailLoad_(); var ms=_msCfg_(data); var gd=data.guestData||{};
  if(!ms||!Object.keys(ms).length)L.push('⚠ mailSettings がありません（物件情報＞自動メール配信設定で保存してください）');
  MAIL_KEYS.forEach(function(mk){
    var c=ms[mk]||{};
    var subj=(c.subject&&(c.subject.ja||c.subject.en))||'';
    var body=(c.body&&(c.body.ja||c.body.en))||'';
    // 部屋タイプ別テンプレートも本文有無の判定対象にする
    var rtWithBody=0, rtTotal=0;
    if(c.roomTypes){ Object.keys(c.roomTypes).forEach(function(rk){ rtTotal++; var t=c.roomTypes[rk]; if(t&&t.body&&String(t.body.ja||t.body.en||'').trim())rtWithBody++; }); }
    L.push('['+mk+'] enabled='+(!!c.enabled)+' / 件名あり='+(!!subj)+' / 本文あり='+(!!body)+(rtTotal?(' / 部屋タイプ別本文 '+rtWithBody+'/'+rtTotal):''));
  });
  var now=new Date(), todayMs=_dayStart_(now);
  var anchors=0, withEmail=0, future=0, sentRC=0, dueRC=0, sampleNoEmail=[];
  Object.keys(gd).forEach(function(k){
    var g=gd[k]; if(!g||g.cont)return; if(g.charter&&!g.charterAnchor)return;
    anchors++;
    var hasEmail=!!(g.email||'').trim(); if(hasEmail)withEmail++;
    var ci=_keyToDate_(k); var fut=ci&&_dayStart_(ci)>=todayMs; if(fut)future++;
    if(g.mailSent&&g.mailSent.reservationCreated)sentRC++;
    if(ms.reservationCreated&&ms.reservationCreated.enabled&&hasEmail&&!(g.mailSent&&g.mailSent.reservationCreated)&&fut)dueRC++;
    if(!hasEmail&&fut&&sampleNoEmail.length<3)sampleNoEmail.push((g.name||'?')+'/ID'+(g.reservationId||'-'));
  });
  L.push('予約(アンカー)総数='+anchors+' / メールアドレス有='+withEmail+' / 未来チェックイン='+future);
  L.push('reservationCreated 既送信フラグ='+sentRC+' / いま送信対象になり得る='+dueRC);
  if(sampleNoEmail.length)L.push('※メール無しの未来予約例: '+sampleNoEmail.join(', '));
  var out=L.join('\n'); Logger.log(out); return out;
}

// 手動で今すぐ自動送信を1回実行（MAIL_AUTOSEND=on のときのみ送信）
function runAutoMailsNow(){ var n=runAutoMails(); Logger.log('runAutoMailsNow: '+n+' 通'); return n; }

// ── 送信対象の事前確認（ドライラン：1通も送らない）───────────────
// 本番前・本番直前に GASエディタから実行して、実際に送られる予定の
// 予約だけが並ぶかを目視確認するための関数。
// runAutoMails() と同じ判定条件を使うので、ここに出ないものは送られない。
function previewAutoMails(){
  var data=_mailLoad_(); var ms=_msCfg_(data); var gd=data.guestData||{};
  var now=new Date(); var jnow=_jstNow_();
  var todayMs=_dayStart_(jnow); var nowMin=jnow.getHours()*60+jnow.getMinutes();
  var rows=[], excluded=0, rtExcluded=0;
  Object.keys(gd).forEach(function(k){
    var g=gd[k];
    if(!g||g.cont)return; if(g.charter&&!g.charterAnchor)return;
    if(!(g.email||'').trim())return;
    if(!_mailCheckoutEligible_(gd,k,g)){ excluded++; return; }
    // 送信対象から外されている施設は除外（runAutoMails と同じ判定）
    if(!_mailRoomTypeAllowed_(ms, _mailRoomTypeKey_(data, _mailRoomId_(k)))){ rtExcluded++; return; }
    var ci=_keyToDate_(k); var ciMs=ci?_dayStart_(ci):null;
    var co=_checkoutDate_(gd,k,g);
    MAIL_KEYS.forEach(function(mk){
      var cfg=ms[mk];
      if(!cfg||!cfg.enabled)return;
      if(g.mailSent&&g.mailSent[mk])return;
      var due=false, when='';
      if(mk==='reservationCreated'){ if(ciMs!==null&&ciMs>=todayMs){due=true;when='即時';} }
      else if(mk==='checkinCode'){
        if(ciMs!==null){
          var daysUntil=Math.round((ciMs-todayMs)/86400000);
          var nb=(parseInt(cfg.sendDaysBefore)||3);
          var st=(cfg.sendTime||'09:00');
          var stMin=(parseInt(st.split(':')[0])||0)*60+(parseInt(st.split(':')[1])||0);
          // runAutoMails と同じ判定にそろえる（予定時刻を過ぎた直前予約も対象）
          if(daysUntil>=0 && daysUntil<nb){
            // 直前予約は予約確定時メールの送信成功から5分後
            var rcCfg0=ms&&ms.reservationCreated;
            var rcAt0=_mailSentAt_(g.mailSent&&g.mailSent.reservationCreated);
            if(rcCfg0&&rcCfg0.enabled&&!rcAt0){due=true;when='保留中（予約確定時メールの送信成功待ち）';}
            else if(rcCfg0&&rcCfg0.enabled&&Date.now()-rcAt0.getTime()<QR_DELAY_AFTER_RESERVATION_MS){
              due=true;when=Utilities.formatDate(new Date(rcAt0.getTime()+QR_DELAY_AFTER_RESERVATION_MS),'Asia/Tokyo','HH:mm')+'（確定メール送信成功の5分後）';
            }
            else {due=true;when='今すぐ（予定時刻経過・直前予約）';}
          }
          else if(daysUntil===nb&&nowMin>=stMin){due=true;when='今すぐ（'+nb+'日前 '+st+'）';}
          else if(daysUntil>nb||(daysUntil===nb&&nowMin<stMin)){
            var d=new Date(ci.getFullYear(),ci.getMonth(),ci.getDate()-nb);
            due=true; when=_ymdOf_(d)+' '+st+'（予定）';
          }
        }
      }
      else if(mk==='checkin'){ if(g.status==='checked_in'||g.status==='checkedin'){
        var cinAt=g.checkedInAt?_jstYmd_(new Date(g.checkedInAt)):'';
        if(!cinAt||cinAt>=MAIL_START_YMD){due=true;when='即時';} } }
      else if(mk==='checkout'){ if(co){
        var coT=String((cfg.sendTime)||MAIL_CHECKOUT_DEFAULT_TIME);
        due=true; when=_ymdOf_(co)+' '+coT+'（チェックアウト日）';
      } }
      if(!due)return;
      rows.push({
        予約ID:g.reservationId||'', 氏名:g.name||'',
        チェックイン:_ymdOf_(ci), チェックアウト:_ymdOf_(co),
        メール種類:mk, 送信予定:when, 言語:_mailLang_(g)
      });
    });
  });
  rows.sort(function(a,b){ return a.チェックアウト<b.チェックアウト?-1:1; });
  var L=['── 自動メール送信対象（ドライラン／1通も送信していません）──',
    '判定日時: '+_jstYmd_(now)+' '+Utilities.formatDate(now,'Asia/Tokyo','HH:mm')+' (JST)',
    '配信開始日: '+MAIL_START_YMD+' / チェックアウト下限: '+MAIL_MIN_CHECKOUT_YMD,
    '開始日に到達しているか: '+(_mailStartReached_(now)?'はい':'いいえ（この時点では0通）'),
    'チェックアウト日で除外した予約: '+excluded+' 件',
    '送信対象外の施設で除外した予約: '+rtExcluded+' 件',
    '対象: '+rows.length+' 件',''];
  rows.forEach(function(r){
    L.push([r.チェックアウト,r.メール種類,r.予約ID,r.氏名,'IN '+r.チェックイン,r.言語,r.送信予定].join(' | '));
  });
  var text=L.join('\n');
  Logger.log(text);
  return text;
}

// 実際に送信された予約の一覧（mailSentがISO日時=実送信。primed:は除外）。お詫び対応用。
function listSentMails(){
  var data=_mailLoad_(); var gd=data.guestData||{};
  var rows=[];
  Object.keys(gd).forEach(function(k){
    var g=gd[k]; if(!g||!g.mailSent)return;
    MAIL_KEYS.forEach(function(mk){
      var v=g.mailSent[mk];
      // ISO日時で始まるものだけが実送信（'primed:'や'skip:'は対象外）
      if(v && /^\d{4}-\d{2}-\d{2}T/.test(String(v))){
        rows.push({ sentAt:v, type:mk, name:g.name||'', reservationId:g.reservationId||'', email:g.email||'', lang:_mailLang_(g) });
      }
    });
  });
  rows.sort(function(a,b){ return a.sentAt<b.sentAt?-1:1; });
  // 読みやすいテキストも作る
  var lines=['送信日時\t種別\t代表者名\t予約ID\tメール\t言語'];
  rows.forEach(function(r){ lines.push(r.sentAt+'\t'+r.type+'\t'+r.name+'\t'+r.reservationId+'\t'+r.email+'\t'+r.lang); });
  var text=lines.join('\n');
  Logger.log('実送信 '+rows.length+' 件\n'+text);
  return text; // タブ区切り（コピペでスプレッドシート貼付可）
}

// Gmailの「送信済み」から実際に送られたメールを一覧化（mailSentフラグが消えても確実）。
// 直近2日の送信済みを対象に、送信日時・宛先・件名を出力。
function listSentFromGmail(){
  var owner=_mailOwner_();
  var threads=GmailApp.search('in:sent newer_than:2d', 0, 300);
  var rows=[];
  threads.forEach(function(th){
    th.getMessages().forEach(function(m){
      var from=String(m.getFrom()||'');
      if(from.indexOf(owner)<0)return; // 自分が送ったメッセージのみ
      rows.push({ when:Utilities.formatDate(m.getDate(),'Asia/Tokyo','yyyy-MM-dd HH:mm'), to:m.getTo()||'', subject:m.getSubject()||'' });
    });
  });
  rows.sort(function(a,b){ return a.when<b.when?-1:1; });
  var lines=['送信日時\t宛先\t件名'];
  rows.forEach(function(r){ lines.push(r.when+'\t'+r.to+'\t'+r.subject); });
  var text=lines.join('\n');
  Logger.log('送信済み '+rows.length+' 件（直近2日）\n'+text);
  return text;
}

// Gmail送信済みをスプレッドシートに書き出してURLを返す
function exportSentFromGmailToSheet(){
  var owner=_mailOwner_();
  var threads=GmailApp.search('in:sent newer_than:2d', 0, 300);
  var rows=[['送信日時','宛先','件名']];
  threads.forEach(function(th){
    th.getMessages().forEach(function(m){
      if(String(m.getFrom()||'').indexOf(owner)<0)return;
      rows.push([Utilities.formatDate(m.getDate(),'Asia/Tokyo','yyyy-MM-dd HH:mm'), m.getTo()||'', m.getSubject()||'']);
    });
  });
  var ss=SpreadsheetApp.create('Gmail送信済み一覧 '+new Date().toISOString().slice(0,16));
  ss.getActiveSheet().getRange(1,1,rows.length,3).setValues(rows);
  Logger.log('送信済み '+(rows.length-1)+' 件 → '+ss.getUrl());
  return ss.getUrl();
}

// 実送信一覧をスプレッドシートに書き出してURLを返す（任意・確認しやすい）
function exportSentMailsToSheet(){
  var data=_mailLoad_(); var gd=data.guestData||{};
  var rows=[['送信日時','種別','代表者名','予約ID','メール','言語']];
  Object.keys(gd).forEach(function(k){
    var g=gd[k]; if(!g||!g.mailSent)return;
    MAIL_KEYS.forEach(function(mk){
      var v=g.mailSent[mk];
      if(v && /^\d{4}-\d{2}-\d{2}T/.test(String(v))) rows.push([v,mk,g.name||'',g.reservationId||'',g.email||'',_mailLang_(g)]);
    });
  });
  var ss=SpreadsheetApp.create('自動メール 実送信一覧 '+new Date().toISOString().slice(0,16));
  var sh=ss.getActiveSheet(); sh.getRange(1,1,rows.length,6).setValues(rows);
  var url=ss.getUrl();
  Logger.log('実送信 '+(rows.length-1)+' 件 → '+url);
  return url;
}

// トリガー本体：自動送信（現在は手動再開指示があるまで完全停止）
// メール種別ごとの「送信すべきか」の判定。条件は従来どおりで、
// runAutoMails から切り出しただけ（種別を外側でまわすため）。
// 直前予約でQR・予約IDメールを送るまでの待機時間（予約確定時メールの送信成功時刻が起点）
var QR_DELAY_AFTER_RESERVATION_MS = 5*60*1000;

// チェックアウト時メールの既定送信時刻（日本時間）。
// 設定が未保存の既存データはこの値として扱う。PMS側の MAIL_CHECKOUT_DEFAULT_TIME と同じ値。
var MAIL_CHECKOUT_DEFAULT_TIME = '10:00';

// mailSent[mk] の値が「実際に送信が成功した日時」かどうかを判定する。
// mailSent には 'primed:...' / 'skip:...' / 'manual-sent:...' のような
// 送信成功ではない値も入るため、ISO日時形式のものだけを成功とみなす。
function _mailSentAt_(v){
  if(!v)return null;
  var s=String(v);
  if(!/^\d{4}-\d{2}-\d{2}T/.test(s))return null;
  var d=new Date(s);
  return isNaN(d.getTime())?null:d;
}

function _mailDue_(mk, cfg, g, gd, k, todayMs, nowMin, ms){
  var ci=_keyToDate_(k); var ciMs=ci?_dayStart_(ci):null;
  if(mk==='reservationCreated'){
    if(ciMs===null || ciMs<todayMs)return false;
    // CSV取込時に入れた送信予定時刻（取込の3分後）を過ぎるまで送らない。
    // 取込直後に送ると、取り違え・取込ミスに気づいて直す前に届いてしまうため。
    // 予定時刻は予約データに保存されているので、ブラウザを閉じていても
    // この定期処理が予定を過ぎた分を拾って送る。
    var sch=g.mailSchedule && g.mailSchedule.reservationCreated;
    if(sch){
      var at=new Date(sch);
      if(!isNaN(at.getTime()) && Date.now()<at.getTime())return false;
    }
    return true;
  }
  if(mk==='checkinCode'){
    if(ciMs===null)return false;
    var daysUntil=Math.round((ciMs-todayMs)/86400000);
    var st=(cfg.sendTime||'09:00').split(':');
    var stMin=(parseInt(st[0])||0)*60+(parseInt(st[1])||0);
    var nb=(parseInt(cfg.sendDaysBefore)||3);
    // 送信予定日時（チェックイン日の nb 日前の sendTime）を過ぎていれば送信対象。
    // 【修正前】daysUntil===nb の「ちょうどその日」だけを対象にしていたため、
    // 予定時刻を過ぎてからCSV取込された直前予約・当日予約は、
    // 予定日を過ぎている（daysUntil<nb）という理由で永久に送信されなかった。
    // 【下限】チェックイン日を過ぎた予約（daysUntil<0）は対象にしない。
    // すでに滞在中のお客様へ、今さらチェックイン案内を送らないため。
    if(daysUntil<0)return false;
    var overdue = daysUntil<nb;                              // 直前予約（予定日時を過ぎている）
    var onTime  = daysUntil===nb && nowMin>=stMin;           // 通常予約（予定日時が到来）
    if(!overdue && !onTime)return false;
    // 【直前予約のみ】予約確定時メールが先に届くよう、その「送信成功」から5分あける。
    // 起点はCSV取込時刻でも送信開始時刻でもなく、送信成功時に記録した mailSent の日時。
    // この日時はクラウドデータに永続化されるため、再読込やCSV再取込でも待機がリセットされない。
    if(overdue){
      var rcCfg = ms && ms.reservationCreated;
      if(rcCfg && rcCfg.enabled){
        var rcAt=_mailSentAt_(g.mailSent && g.mailSent.reservationCreated);
        if(!rcAt)return false;                                           // 確定メールがまだ送信成功していない
        if(Date.now()-rcAt.getTime() < QR_DELAY_AFTER_RESERVATION_MS)return false;          // 5分未経過
      }
    }
    return true;
  }
  if(mk==='checkin'){
    // 再開日より前に行われたチェックインには送らない（過去イベントへの追いかけ送信を防ぐ）
    if(g.status!=='checked_in' && g.status!=='checkedin')return false;
    var cinAt=g.checkedInAt?_jstYmd_(new Date(g.checkedInAt)):'';
    return !cinAt || cinAt>=MAIL_START_YMD;
  }
  if(mk==='checkout'){
    var co=_checkoutDate_(gd,k,g);
    if(!co || _dayStart_(co)!==todayMs)return false;
    // 【修正前】時刻を見ていなかったため、チェックアウト日になった瞬間
    // （＝日本時間00:00直後の最初のトリガー）に送信されていた。
    // チェックアウト日の設定時刻（既定10:00）を過ぎるまでは送らない。
    // nowMin は日本時間での「0時からの経過分」（_jstNow_ 由来）なので、
    // ブラウザやサーバーのタイムゾーンの影響を受けない。
    var coSt=String(cfg.sendTime||MAIL_CHECKOUT_DEFAULT_TIME).split(':');
    var coStMin=(parseInt(coSt[0])||0)*60+(parseInt(coSt[1])||0);
    return nowMin>=coStMin;
  }
  return false;
}

// 自動送信の入口。時限トリガーとCSV取込直後のPOSTが同時に走ると、
// 両方が「未送信」と判定して同じメールを二重に送ってしまう。
// （送信済みフラグは実行の最後にまとめて保存するため、途中では互いに見えない）
// 必ずここで直列化し、他が実行中なら今回は何もしない（次の実行で送られる）。
function runAutoMails(){
  var amLock = LockService.getScriptLock();
  if(!amLock.tryLock(1000)){ Logger.log('runAutoMails: 他の実行中のためスキップ'); return 0; }
  try { return _runAutoMailsUnlocked_(); }
  finally { amLock.releaseLock(); }
}

function _runAutoMailsUnlocked_(){
  var props=PropertiesService.getScriptProperties();
  if(props.getProperty('MAIL_AUTOSEND')!=='on'){ Logger.log('runAutoMails: 無効（MAIL_AUTOSEND≠on）'); return 0; }
  if(props.getProperty('MAIL_PRIMED')!=='yes'){ Logger.log('runAutoMails: 中止（先に primeMailFlags() を実行してください）'); return 0; }
  // ★ 再開日ガード：日本時間で 2026/10/06 になるまでは何があっても送らない。
  //   （誤ってautosend_ON()やトリガー設置を先に行っても送信されない）
  var now=new Date();
  if(!_mailStartReached_(now)){
    Logger.log('runAutoMails: 自動配信の開始日('+MAIL_START_YMD+')前のため送信しません（現在 '+_jstYmd_(now)+'）');
    return 0;
  }
  var data=_mailLoad_(); var ms=_msCfg_(data); var gd=data.guestData||{};
  // 日付・時刻の判定はすべて日本時間で行う
  var jnow=_jstNow_();
  var todayMs=_dayStart_(jnow); var nowMin=jnow.getHours()*60+jnow.getMinutes();
  var sent=0;
  var keys=Object.keys(gd);
  // ★メール種別を外側でまわす。MAIL_KEYS の先頭が reservationCreated のため、
  //   1回の実行で送信上限(MAIL_SEND_CAP)に達しても、予約確定時メールが
  //   最優先で送られる。予約ごとに4種別を送る順序だと、先頭の数予約で
  //   上限を使い切り、他の予約の予約確定時メールが後回しになっていた。
  for(var t=0;t<MAIL_KEYS.length;t++){
    if(sent>=MAIL_SEND_CAP)break;
    var mk=MAIL_KEYS[t]; var cfg=ms[mk];
    if(!cfg||!cfg.enabled)continue;
    for(var i=0;i<keys.length;i++){
      if(sent>=MAIL_SEND_CAP)break;
      var k=keys[i], g=gd[k];
      if(!g||g.cont)continue; if(g.charter&&!g.charterAnchor)continue;
      if(!(g.email||'').trim())continue;
      // ★ チェックアウト日ガード：10/06以前にチェックアウトする予約は全種別で対象外。
      //   すでにチェックアウト済みの予約へ再開に伴うメールが飛ぶのも同時に防げる。
      if(!_mailCheckoutEligible_(gd, k, g))continue;
      g.mailSent=g.mailSent||{};
      if(g.mailSent[mk])continue;
      if(!_mailDue_(mk, cfg, g, gd, k, todayMs, nowMin, ms))continue;
      try{
        var r=_mailSendOne_(data, mk, g, k, mk, cfg, {});
        if(r&&r.sent){
          var sentAt=new Date().toISOString();
          // mailSent : 二重送信防止用の状態（'skip:...' 等の非日時も入る）
          g.mailSent[mk]=sentAt;
          // mailHistory : 予約詳細画面の「前回送信」が読むプロパティ。
          // 手動送信(type=sendMail)と同じものを使う。これが無かったため、
          // 自動送信しても詳細画面が「前回送信：なし」のままだった。
          // Gmail API が成功した場合のみ記録する（失敗時は従来の日時を残す）。
          g.mailHistory=g.mailHistory||{};
          g.mailHistory[mk]=sentAt;
          sent++;
        }
        // テンプレート未設定（件名・本文が空の場合を含む）は恒久スキップにしない。
        // 後からタイトル・本文を設定すれば、次回の実行で送信対象に戻る。
        // 施設を送信対象に戻した場合も、次回の実行で送信対象に戻す
        else if(!(r&&(r.skipped==='no-template'||r.skipped==='empty-subject-or-body'||r.skipped==='room-type-disabled'))){
          g.mailSent[mk]='skip:'+(r&&r.skipped||'?');
        }
      }catch(e){ Logger.log('send error '+mk+' '+k+': '+e); }
    }
  }
  if(sent>0)_mailSave_(data);
  Logger.log('runAutoMails: 送信 '+sent+' 通');
  return sent;
}

// 有効化/無効化と定期トリガー設置（GASエディタから手動実行）
function setAutosend(on){ PropertiesService.getScriptProperties().setProperty('MAIL_AUTOSEND', on?'on':'off'); return 'MAIL_AUTOSEND='+(on?'on':'off'); }
// 引数なしラッパー（GASエディタの「実行」用）
function autosend_ON(){ var r=setAutosend(true); Logger.log(r); return r; }
function autosend_OFF(){ var r=setAutosend(false); Logger.log(r); return r; }
function installMailTrigger(){
  removeMailTrigger();
  ScriptApp.newTrigger('runAutoMails').timeBased().everyMinutes(5).create();
  return '5分間隔の自動送信トリガーを設置しました';
}
function removeMailTrigger(){
  var n=0; ScriptApp.getProjectTriggers().forEach(function(t){ if(t.getHandlerFunction()==='runAutoMails'){ ScriptApp.deleteTrigger(t); n++; } });
  return '既存トリガー '+n+' 件を削除しました';
}

// ============================================================
//  日次バックアップ
//  hotel134_data.json を毎日1回「バックアップ」フォルダへ日付付きコピー。
//  保持期間30日（古いものは自動でゴミ箱へ）。
//  導入手順：GASエディタで installBackupTrigger() を1回実行するだけ。
//  復旧手順：listBackups() で一覧確認 → restoreFromBackup('ファイル名') を実行。
// ============================================================
const BACKUP_FOLDER_NAME = 'バックアップ';
const BACKUP_KEEP_DAYS = 30;

function _getBackupFolder_(){
  const parent = getFolder();
  const it = parent.getFoldersByName(BACKUP_FOLDER_NAME);
  return it.hasNext() ? it.next() : parent.createFolder(BACKUP_FOLDER_NAME);
}

// バックアップ本体（トリガーから毎日実行。手動実行も可）
// 宿泊データ（hotel134_data_）とレンタルスペースデータ（rental_space_data_）の
// 両方をバックアップする（レンタル側は以前バックアップ対象に含まれておらず、
// 復旧手段がGoogleドライブの「版の管理」しかない状態だったため追加）。
function backupHotelData(){
  const bf = _getBackupFolder_();
  const stamp = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
  const msgs = [];
  msgs.push(_backupOneFile_(getHotelFile(), 'hotel134_data_', stamp, bf));
  msgs.push(_backupOneFile_(getRentalFile(), 'rental_space_data_', stamp, bf));
  const msg = msgs.join(' / ');
  Logger.log(msg);
  return msg;
}

function _backupOneFile_(sourceFile, prefix, stamp, bf){
  const name = prefix + stamp + '.json';
  // 同日分が既にあれば置き換え（多重トリガー・手動再実行対策）
  const dup = bf.getFilesByName(name);
  while(dup.hasNext()) dup.next().setTrashed(true);
  sourceFile.makeCopy(name, bf);
  // 保持期間を過ぎた古いバックアップをゴミ箱へ（誤削除してもゴミ箱から30日は戻せる）
  const cutoff = Date.now() - BACKUP_KEEP_DAYS * 86400000;
  const files = bf.getFiles();
  let removed = 0;
  while(files.hasNext()){
    const f = files.next();
    if(f.getName().indexOf(prefix) === 0 && f.getDateCreated().getTime() < cutoff){
      f.setTrashed(true); removed++;
    }
  }
  return 'バックアップ完了: ' + name + (removed ? '（古いもの' + removed + '件を整理）' : '');
}

// ============================================================
//  稼働率：日別の記録（サーバー側）
//  これまではPMSを開いたまま22時を迎えた日にだけ記録されていたため、
//  誰も画面を開いていない日は記録が残らずグラフが途切れていた。
//  GASの定期トリガーで毎日記録し、PCの開閉に左右されないようにする。
//  集計方法はPMS側(occUsedCellsByGroup)と完全に同じにそろえてある。
// ============================================================
var OCC_GROUPS_FROM_ = { y:2026, m:11 };   // 施設別の内訳を記録し始めた年月

// guestDataのキーを組み立てる（PMS側 gk() と同じ。2026年は年を省く形式）
function _occKey_(y,m,r,d){
  var dt=new Date(y,m-1,d);
  var yy=dt.getFullYear(), mm=dt.getMonth()+1, dd=dt.getDate();
  return yy===2026 ? (mm+':'+r+':'+dd) : (yy+':'+mm+':'+r+':'+dd);
}
function _occDaysInMonth_(y,m){ return new Date(y,m,0).getDate(); }

// 指定年月の使用セル数を区分ごとに集計する。
// PMS側と同じ数え方：通常予約のセルは1、貸切はアンカーで
// 「占有する建物の各区分の部屋数 × 泊数」を割り振る（区分別に数えても合計が一致する）。
function _occUsedCellsByGroup_(data, year, month){
  var rooms=data.rooms||[], gd=data.guestData||{};
  var out={};
  var groups=[];
  rooms.forEach(function(r){ if(r&&r.group&&groups.indexOf(r.group)<0)groups.push(r.group); });
  groups.forEach(function(g){ out[g]=0; });
  var cntOf=function(key){ var n=0; rooms.forEach(function(r){ if(r&&r.group===key)n++; }); return n; };
  var HONKAN=[], ANNEX=[];
  groups.forEach(function(g){
    if(g.indexOf('本館')===0)HONKAN.push(g);
    else if(g.indexOf('ANNEX')===0)ANNEX.push(g);
  });
  var days=_occDaysInMonth_(year,month);
  var charterCounted={};
  for(var d=1;d<=days;d++){
    for(var i=0;i<rooms.length;i++){
      var room=rooms[i]; if(!room)continue;
      var g=gd[_occKey_(year,month,room.id,d)];
      if(!g)continue;
      if(g.charter){
        if(!g.charterAnchor)continue;
        var cg=g.charterGroup||'本館';
        var ck=cg+':'+d;
        if(charterCounted[ck])continue;
        charterCounted[ck]=true;
        var cNights=1;
        while(true){
          var next=gd[_occKey_(year,month,room.id,d+cNights)];
          if(!next||!next.charter)break;
          if(next.charterAnchor)break;
          if(!next.cont)break;
          cNights++;
        }
        var keys=(cg==='ANNEX')?ANNEX:HONKAN;
        for(var k=0;k<keys.length;k++) out[keys[k]]+=cntOf(keys[k])*cNights;
      } else if(out[room.group]!==undefined){
        out[room.group]++;
      }
    }
  }
  return out;
}

// 当日分の稼働データを記録する。毎日22時台のトリガーから呼ばれる。
// 画面のフィルター状態に左右されず、常に全区分を記録する。
// 既に記録がある日は上書きする（同じ日に複数回走っても最新値になるだけ）。
function recordDailyOccupancy(){
  var lock=LockService.getScriptLock();
  try{ lock.waitLock(20000); }
  catch(e){ Logger.log('recordDailyOccupancy: ロック取得失敗。今回はスキップ'); return 'busy'; }
  try{
    var jst=_jstNow_();
    var y=jst.getFullYear(), m=jst.getMonth()+1, d=jst.getDate();
    var file=getHotelFile();
    var data=JSON.parse(file.getBlob().getDataAsString());
    var days=_occDaysInMonth_(y,m);
    var by=_occUsedCellsByGroup_(data,y,m);

    // ① 全体の累計（occCumul）。全区分の合計を入れる。
    var total=0; Object.keys(by).forEach(function(k){ total+=by[k]; });
    data.occCumul=data.occCumul||{};
    data.occCumul[y]=data.occCumul[y]||{};
    var cum=data.occCumul[y][m];
    if(!Array.isArray(cum))cum=[];
    while(cum.length<days)cum.push(null);
    cum[d-1]=total;
    data.occCumul[y][m]=cum;

    // ② 施設・部屋タイプ別の内訳（occGroups）。2026年11月以降のみ。
    var tracked=(y>OCC_GROUPS_FROM_.y)||(y===OCC_GROUPS_FROM_.y&&m>=OCC_GROUPS_FROM_.m);
    if(tracked){
      data.occGroups=data.occGroups||{};
      data.occGroups[y]=data.occGroups[y]||{};
      data.occGroups[y][m]=data.occGroups[y][m]||{};
      Object.keys(by).forEach(function(key){
        var arr=data.occGroups[y][m][key];
        if(!Array.isArray(arr))arr=[];
        while(arr.length<days)arr.push(null);
        arr[d-1]=by[key];
        data.occGroups[y][m][key]=arr;
      });
    }

    data.updatedAt=new Date().toISOString();
    data.updatedBy='occ-auto';
    file.setContent(JSON.stringify(data));
    _setUpdatedAtProp_(data.updatedAt);
    var msg=y+'/'+m+'/'+d+' の稼働データを記録しました（合計 '+total+'）';
    Logger.log(msg);
    return msg;
  } finally { lock.releaseLock(); }
}

// 毎日22時台（日本時間）に稼働データを記録するトリガーを設置（1回だけ実行）
function installOccTrigger(){
  removeOccTrigger();
  ScriptApp.newTrigger('recordDailyOccupancy').timeBased().everyDays(1).atHour(22).create();
  var first=recordDailyOccupancy();   // 初回分をその場で記録（動作確認を兼ねる）
  var msg='毎日22時台の稼働データ記録トリガーを設置しました。'+first;
  Logger.log(msg);
  return msg;
}
function removeOccTrigger(){
  var n=0;
  ScriptApp.getProjectTriggers().forEach(function(t){
    if(t.getHandlerFunction()==='recordDailyOccupancy'){ ScriptApp.deleteTrigger(t); n++; }
  });
  return '既存の稼働記録トリガー '+n+' 件を削除しました';
}

// 毎日午前4時（日本時間）にバックアップを実行するトリガーを設置（1回だけ実行）
function installBackupTrigger(){
  ScriptApp.getProjectTriggers().forEach(function(t){
    if(t.getHandlerFunction()==='backupHotelData') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('backupHotelData').timeBased().everyDays(1).atHour(4).create();
  // 初回分をその場で1つ作成（動作確認を兼ねる）
  const first = backupHotelData();
  const msg = '毎日4時のバックアップトリガーを設置しました。' + first;
  Logger.log(msg);
  return msg;
}
function removeBackupTrigger(){
  var n=0; ScriptApp.getProjectTriggers().forEach(function(t){ if(t.getHandlerFunction()==='backupHotelData'){ ScriptApp.deleteTrigger(t); n++; } });
  return 'バックアップトリガー '+n+' 件を削除しました';
}

// バックアップ一覧（新しい順）。復旧時にファイル名を確認する用途
function listBackups(){
  const bf = _getBackupFolder_();
  const files = bf.getFiles();
  const rows = [];
  while(files.hasNext()){
    const f = files.next();
    rows.push({ name:f.getName(), size:Math.round(f.getSize()/1024)+'KB', created:Utilities.formatDate(f.getDateCreated(),'Asia/Tokyo','yyyy-MM-dd HH:mm') });
  }
  rows.sort(function(a,b){ return a.name<b.name?1:-1; });
  const text = rows.map(function(r){ return r.name+'\t'+r.size+'\t'+r.created; }).join('\n') || '（バックアップはまだありません）';
  Logger.log(rows.length+'件\n'+text);
  return text;
}

// 緊急復旧：指定したバックアップの内容で本体を上書きする
// 例）restoreFromBackup('hotel134_data_2026-07-10.json')
//    restoreFromBackup('rental_space_data_2026-07-10.json')  ←レンタルスペースデータの復旧
// ※実行前に自動で「復旧直前」のバックアップを取るので、間違えてももう一度戻せる
function restoreFromBackup(fileName){
  if(!fileName) return '復旧するファイル名を指定してください（listBackups()で確認できます）';
  const isRental = fileName.indexOf('rental_space_data_') === 0;
  const targetFile = isRental ? getRentalFile() : getHotelFile();
  const restorePrefix = isRental ? 'rental_space_data_restore前_' : 'hotel134_data_restore前_';
  const bf = _getBackupFolder_();
  const it = bf.getFilesByName(fileName);
  if(!it.hasNext()) return 'バックアップが見つかりません: ' + fileName;
  const backup = it.next();
  const content = backup.getBlob().getDataAsString();
  try { JSON.parse(content); } catch(e){ return '中止：バックアップのJSONが壊れています（' + e.message + '）'; }
  // 復旧直前の状態も退避（やり直し可能に）
  const stamp = Utilities.formatDate(new Date(), 'Asia/Tokyo', "yyyy-MM-dd_HHmm");
  targetFile.makeCopy(restorePrefix + stamp + '.json', bf);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try { targetFile.setContent(content); }
  finally { lock.releaseLock(); }
  const msg = '復旧完了: ' + fileName + ' の内容で' + (isRental?'レンタルスペースデータ':'本体') + 'を上書きしました（直前の状態も退避済み）';
  Logger.log(msg);
  return msg;
}