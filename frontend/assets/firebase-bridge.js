/* Firebase owns identity; the server owns roles, money, inventory and orders. */
(() => {
'use strict';
const CDN='https://www.gstatic.com/firebasejs/11.10.0/';
let sdk,pending,resolver,totpSecret,appCheck,captchaScript;
const toast=(m,t)=>window.GNStore?.toast(m,t);
const errorMessage=e=>({'auth/invalid-credential':'Incorrect email or password.','auth/operation-not-allowed':'Enable this provider in the Firebase Console.','auth/unauthorized-domain':'Add this domain to Firebase authorized domains.','auth/email-already-in-use':'An account already exists for this email. Sign in or reset your password.','auth/requires-recent-login':'Sign out and sign in again.'}[e.code]||e.message||'Authentication failed.');
async function init(){
  if(pending)return pending;
  pending=(async()=>{
    const cfg=await GNConfigReady;if(!cfg.firebase?.enabled)throw new Error('Firebase sign-in is currently unavailable.');
    const [appSDK,authSDK]=await Promise.all([import(CDN+'firebase-app.js'),import(CDN+'firebase-auth.js')]);
    const app=appSDK.getApps().length?appSDK.getApp():appSDK.initializeApp(cfg.firebase.config),auth=authSDK.getAuth(app);
    await authSDK.setPersistence(auth,authSDK.browserLocalPersistence);await auth.authStateReady();
    sdk={app,auth,...authSDK};
    if(cfg.firebase.appCheckSiteKey){
      const ac=await import(CDN+'firebase-app-check.js');
      appCheck={instance:ac.initializeAppCheck(app,{provider:new ac.ReCaptchaV3Provider(cfg.firebase.appCheckSiteKey),isTokenAutoRefreshEnabled:true}),getToken:ac.getToken};
    }
    return sdk;
  })().catch(error=>{pending=null;throw error;});
  return pending;
}
async function appCheckToken(){
  if(!(await GNConfigReady).firebase?.appCheckSiteKey)return '';
  await init();return (await appCheck.getToken(appCheck.instance,false)).token;
}
const captchaWidgets=new WeakMap();
async function loadCaptcha(){
  if(window.grecaptcha?.render)return;
  if(!captchaScript)captchaScript=new Promise((resolve,reject)=>{
    const script=document.createElement('script');script.src='https://www.google.com/recaptcha/api.js?render=explicit';script.async=true;script.defer=true;
    script.onload=()=>grecaptcha.ready(resolve);script.onerror=()=>reject(new Error('Could not load the verification challenge.'));document.head.append(script);
  }).catch(error=>{captchaScript=null;throw error;});
  return captchaScript;
}
async function mountCaptcha(){
  const cfg=await GNConfigReady;if(!cfg.recaptcha?.enabled||cfg.recaptcha.mode==='v3')return;
  try{await loadCaptcha();document.querySelectorAll('[data-recaptcha]').forEach(box=>{if(!captchaWidgets.has(box))captchaWidgets.set(box,grecaptcha.render(box,{sitekey:cfg.recaptcha.siteKey}));});}catch(error){toast(error.message,'err');}
}
async function captcha(action,scope=document){
  const cfg=await GNConfigReady;if(!cfg.recaptcha?.enabled)return null;
  if(cfg.recaptcha.mode==='v3'){
    if(!window.grecaptcha?.execute)await new Promise((resolve,reject)=>{
      const script=document.createElement('script');script.src='https://www.google.com/recaptcha/api.js?render='+encodeURIComponent(cfg.recaptcha.siteKey);script.onload=()=>grecaptcha.ready(resolve);script.onerror=()=>reject(new Error('Verification load failed'));document.head.append(script);
    });
    return grecaptcha.execute(cfg.recaptcha.siteKey,{action});
  }
  await mountCaptcha();
  const box=scope.querySelector('[data-recaptcha]')||document.querySelector('[data-recaptcha="login"]'),widget=box&&captchaWidgets.get(box),token=widget===undefined?'':grecaptcha.getResponse(widget);
  if(!token)throw new Error('Complete the verification challenge.');
  return token;
}
async function exchange(user,name,form,recaptchaToken){
  const verification=recaptchaToken===undefined?await captcha('login',form||document):recaptchaToken;
  const result=await GNApi.post('/api/auth/firebase/session',{id_token:await user.getIdToken(true),name:name||null,recaptcha_token:verification});
  GNStore.store.setUser(result);await GNStore.loadCustomer();GNStore.render();return result;
}
async function complete(result,name,form,recaptchaToken){
  resolver=null;const user=await exchange(result.user,name,form,recaptchaToken);
  toast(user.email_verified?'Signed in.':'Check your email and verify it before placing an order.','ok');
  const intended=sessionStorage.getItem('gn_return_to');sessionStorage.removeItem('gn_return_to');
  location.hash=intended==='admin'&&user.role!=='customer'?'#/admin':'#/account';
}
const GOOGLE_REDIRECT_KEY='gn_google_redirect',GOOGLE_REDIRECT_PENDING_KEY='gn_google_redirect_pending';
async function finishGoogleRedirect(){
  const savedText=sessionStorage.getItem(GOOGLE_REDIRECT_KEY);if(!savedText)return;
  try{
    const s=await init(),result=await s.getRedirectResult(s.auth);
    if(!result?.user)return;
    let saved={};try{saved=JSON.parse(savedText);}catch(_){}
    const token=saved.recaptchaToken??null;
    if(token&&Date.now()-Number(saved.startedAt||0)>110000){
      sessionStorage.setItem(GOOGLE_REDIRECT_PENDING_KEY,'1');
      const button=document.querySelector('[data-firebase-action="google"]');
      if(button)button.textContent='Finish Google sign-in';
      await mountCaptcha();toast('Google sign-in is ready. Complete verification, then click Finish Google sign-in.','ok');return;
    }
    await complete(result,null,document,token);
  }catch(error){
    if(error.code==='auth/multi-factor-auth-required'){try{await mfa(error);}catch(next){toast(errorMessage(next),'err');}}
    else toast(errorMessage(error),'err');
  }finally{sessionStorage.removeItem(GOOGLE_REDIRECT_KEY);}
}
async function mfa(error){
  const s=await init();resolver=s.getMultiFactorResolver(s.auth,error);
  if(!resolver.hints.some(h=>h.factorId==='totp'))throw new Error('The configured second factor is not TOTP. Check the supported provider setup.');
  const box=document.querySelector('.gn-auth-form .co-card');if(!box)throw new Error('Open the account sign-in page to complete MFA.');
  box.innerHTML='<h2>Staff verification</h2><p>Enter the 6-digit code from your authenticator app.</p><form data-firebase="mfa"><label class="field"><span class="lbl">Code</span><input class="input en" name="code" required pattern="[0-9]{6}" maxlength="6" inputmode="numeric" autocomplete="one-time-code"></label><div data-recaptcha="login"></div><button class="btn btn-primary btn-block" type="submit">Verify</button></form>';
  await mountCaptcha();
}
async function logout(){
  await GNApi.post('/api/auth/logout',{});
  if(sdk)await sdk.signOut(sdk.auth);else if(window.GNConfig?.firebase?.enabled){try{const s=await init();await s.signOut(s.auth);}catch(_){}}
  window.GNStore?.store.logout();sessionStorage.removeItem('gn_authenticated');sessionStorage.removeItem('gn_admin_authenticated');
}
document.addEventListener('submit',async event=>{
  const form=event.target;if(!form.hasAttribute('data-firebase'))return;
  event.preventDefault();if(form.dataset.busy||!form.reportValidity())return;
  const kind=form.dataset.firebase||form.dataset.form,fd=new FormData(form),get=k=>k==='password'?String(fd.get(k)||''):String(fd.get(k)||'').trim(),button=form.querySelector('[type=submit]');
  form.dataset.busy='1';if(button)button.disabled=true;
  try{
    const s=await init();
    if(kind==='login')await complete(await s.signInWithEmailAndPassword(s.auth,get('email'),get('password')),null,form);
    else if(kind==='register'){
      const result=await s.createUserWithEmailAndPassword(s.auth,get('email'),get('password'));
      await s.updateProfile(result.user,{displayName:get('name')});await s.sendEmailVerification(result.user);await complete(result,get('name'),form);
    }else if(kind==='mfa'){
      if(!resolver)throw new Error('Start signing in again.');
      const hint=resolver.hints.find(h=>h.factorId==='totp');
      await complete(await resolver.resolveSignIn(s.TotpMultiFactorGenerator.assertionForSignIn(hint.uid,get('code'))),null,form);
    }else if(kind==='reset'){await s.sendPasswordResetEmail(s.auth,get('email'));toast('If an account exists, a password reset email will be sent.','ok');form.reset();}
    else if(kind==='totp-start'){
      if(!s.auth.currentUser?.emailVerified)throw new Error('Sign in with a verified email address.');
      await s.reauthenticateWithCredential(s.auth.currentUser,s.EmailAuthProvider.credential(s.auth.currentUser.email,get('password')));
      totpSecret=await s.TotpMultiFactorGenerator.generateSecret(await s.multiFactor(s.auth.currentUser).getSession());
      const box=document.getElementById('gnTotpEnroll');
      box.innerHTML='<p class="note-box">Enter this secret manually in your authenticator app. Do not share it with anyone.</p><code class="gn-private-code"></code><form data-firebase="totp-finish"><label class="field"><span class="lbl">6-digit code</span><input class="input en" name="code" required pattern="[0-9]{6}" autocomplete="one-time-code"></label><button class="btn btn-primary" type="submit">Confirm MFA</button></form>';
      box.querySelector('code').textContent=totpSecret.secretKey;
    }else if(kind==='totp-finish'){
      if(!totpSecret||!s.auth.currentUser)throw new Error('Start enrollment again.');
      await s.multiFactor(s.auth.currentUser).enroll(s.TotpMultiFactorGenerator.assertionForEnrollment(totpSecret,get('code')),'Glow Nuture staff');
      totpSecret=null;await logout();toast('MFA enabled. Sign in again.','ok');location.hash='#/account';
    }
  }catch(error){if(error.code==='auth/multi-factor-auth-required'){try{await mfa(error);}catch(next){toast(errorMessage(next),'err');}}else toast(errorMessage(error),'err');}
  finally{delete form.dataset.busy;if(button)button.disabled=false;const box=form.querySelector('[data-recaptcha]'),widget=box&&captchaWidgets.get(box);if(widget!==undefined)window.grecaptcha?.reset(widget);}
});
document.addEventListener('click',async event=>{
  const button=event.target.closest('[data-firebase-action]');if(!button||button.disabled)return;
  event.preventDefault();button.disabled=true;
  try{
    const s=await init(),cfg=await GNConfigReady,action=button.dataset.firebaseAction;
    if(action==='google'){
      if(!cfg.firebase.google)throw new Error('Google sign-in is currently unavailable.');
      if(sessionStorage.getItem(GOOGLE_REDIRECT_PENDING_KEY)==='1'&&s.auth.currentUser){
        const token=await captcha('login');
        await complete({user:s.auth.currentUser},null,document,token);
        sessionStorage.removeItem(GOOGLE_REDIRECT_PENDING_KEY);button.textContent='Google';
      }else{
        const token=await captcha('login');
        sessionStorage.setItem(GOOGLE_REDIRECT_KEY,JSON.stringify({recaptchaToken:token,startedAt:Date.now()}));
        await s.signInWithRedirect(s.auth,new s.GoogleAuthProvider());
      }
    }else if(action==='verify'){if(!s.auth.currentUser)throw new Error('Sign in required');await s.sendEmailVerification(s.auth.currentUser);toast('Verification email sent.','ok');}
    else if(action==='refresh-identity'){if(!s.auth.currentUser)throw new Error('Sign in required');await s.reload(s.auth.currentUser);await exchange(s.auth.currentUser);toast('Verification status refreshed.','ok');}
  }catch(error){if(error.code==='auth/multi-factor-auth-required'){try{await mfa(error);}catch(next){toast(errorMessage(next),'err');}}else toast(errorMessage(error),'err');}
  finally{if(button.isConnected)button.disabled=false;}
});
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',finishGoogleRedirect,{once:true});else finishGoogleRedirect();
async function enablePush(){
  const s=await init(),cfg=await GNConfigReady;
  if(!s.auth.currentUser||!GNStore.store.state.user)throw new Error('Sign in to enable push.');
  if(!('Notification' in window)||!('serviceWorker' in navigator))throw new Error('Browser push unsupported.');
  if(await Notification.requestPermission()!=='granted')throw new Error('Notification permission was not granted.');
  const messaging=await import(CDN+'firebase-messaging.js');if(!await messaging.isSupported())throw new Error('Browser push unsupported.');
  const registration=await navigator.serviceWorker.register('/firebase-messaging-sw.js');
  const token=await messaging.getToken(messaging.getMessaging(s.app),{vapidKey:cfg.firebase.vapidKey,serviceWorkerRegistration:registration});
  if(!token)throw new Error('Notification token unavailable.');
  await GNApi.post('/api/push/subscriptions',{token,consent:true,marketing:false});
  messaging.onMessage(messaging.getMessaging(s.app),p=>{if(p.data?.title)toast(p.data.title);});
}
let analytics;
async function consentAnalytics(enabled){
  if(!(await GNConfigReady).analyticsEnabled||(!enabled&&!analytics))return;
  const s=await init(),a=await import(CDN+'firebase-analytics.js');
  if(await a.isSupported()){analytics=analytics||a.getAnalytics(s.app);a.setAnalyticsCollectionEnabled(analytics,Boolean(enabled));}
}
window.GNAuth={init,logout,captcha,mountCaptcha,appCheckToken,enablePush,consentAnalytics};
document.addEventListener('gn-render',()=>setTimeout(mountCaptcha,80));document.addEventListener('gn-auth-mounted',mountCaptcha);
})();
