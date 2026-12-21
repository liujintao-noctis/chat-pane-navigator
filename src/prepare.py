"""Prepare local ASAR overlays from the installed ChatGPT resources."""

from contextlib import contextmanager
from hashlib import sha256
from html.parser import HTMLParser
from pathlib import Path
import fcntl
import json
import os
import re
import shutil
import stat
import struct
import sys
import tempfile


SOURCE = Path(__file__).resolve().parent
SYSTEM_RESOURCES = Path("/usr/lib/chatgpt/resources")
BOOTSTRAP = ".vite/build/early-bootstrap.js"
MAIN_ENTRY = "chat-pane-navigator-main.cjs"
PRELOAD_ENTRY = "chat-pane-navigator-preload.cjs"
PLACEMENT_ENTRY = "chat-pane-navigator-window-placement.cjs"
ELECTRON_ENTRIES = (
    (MAIN_ENTRY, "electron/main.cjs"),
    (PRELOAD_ENTRY, "electron/preload.cjs"),
    (PLACEMENT_ENTRY, "electron/window-placement.cjs"),
    ("shared-session-home.cjs", "electron/shared-session-home.cjs"),
    ("chat-pane-navigator-workspace.cjs", "electron/workspace.cjs"),
    ("chat-pane-navigator-pane-tree.cjs", "electron/pane-tree.cjs"),
    ("chat-pane-navigator-workspace-library.cjs", "electron/workspace-library.cjs"),
)
ACCOUNT_ENTRIES = (
    ("chat-pane-navigator-account-switcher.cjs", "electron/account-switcher.cjs"),
    ("account-switcher-runtime.cjs", "electron/account-switcher-runtime.cjs"),
    ("account-switcher-LICENSE.txt", "electron/account-switcher-LICENSE.txt"),
)
HANDOFF_ENTRY = ("chat-pane-navigator-native-handoff.cjs", "electron/native-handoff.cjs")
QUOTA_ENTRY = ("chat-pane-navigator-quota-source.cjs", "electron/quota-source.cjs")
EDIT_ENTRIES = (("edit-access.cjs", "electron/edit-access.cjs"), ("edit-bridge.cjs", "electron/edit-bridge.cjs"))
QUOTA_TRANSPORT = "app-server-host.js"
QUOTA_TRANSPORT_DIGEST = "60679b2264959f276887339d7e41ebdc2f7df76d9573a44d726bec0246472ac0"
HANDOFF_HOST_ASSET = ".vite/build/app-server-host-525-4e1bd219c5848b40.js"
HANDOFF_HOST_DIGEST = "aaa34c12bb410dae44884ce863d138bdc2d188217f583444172650c833e2bbe9"
HANDOFF_VIEW_ASSET = "318182.266fcaf111.js"
HANDOFF_VIEW_DIGEST = "bcefb63edf4fff38f6b0140ba6ebe99b4e7f96a33f1db3e7608cee0a584ceac8"
WRITER_CONFLICT_ASSET = "311004.c8bdac8456.js"
WRITER_CONFLICT_DIGEST = "83e0cf5b417e76f51825897108ddbbb73f606b9d026d0fa0f90ac61287de4ad1"
PANE_VIEW_PATCH = (
    (b'"data-app-shell-shared-local-frame":!0,"data-app-shell-active-page":f,',
     b'"data-cpn-route-kind":c?u.route.routeKind:void 0,"data-cpn-conversation-id":c?u.route.conversationId:void 0,'),
    (b'{ref:L,className:P,"data-app-shell-active-page":I,',
     b'"data-cpn-route-kind":I?x.route.routeKind:void 0,"data-cpn-conversation-id":I?x.route.conversationId:void 0,'),
)
HANDOFF_VIEW_PATCH = (
    (
        b'"data-app-shell-shared-local-frame":!0,"data-app-shell-active-page":f,children:n',
        b'"data-app-shell-shared-local-frame":!0,"data-app-shell-active-page":f,'
        b'"data-cpn-active-topic":c&&u.route.routeKind==="local-thread"&&'
        b'(u.route.hostId==null||u.route.hostId==="local"||u.route.hostId==="cpn-cli-quota")?'
        b'u.route.conversationId:void 0,"data-cpn-quota-host":u.route.hostId,children:n',
    ),
    (
        b'{ref:L,className:P,"data-app-shell-active-page":I,children:p}',
        b'{ref:L,className:P,"data-app-shell-active-page":I,'
        b'"data-cpn-active-topic":I&&x.route.routeKind==="local-thread"&&'
        b'(x.route.hostId==null||x.route.hostId==="local"||x.route.hostId==="cpn-cli-quota")?'
        b'x.route.conversationId:void 0,"data-cpn-quota-host":x.route.hostId,children:p}',
    ),
)
ACCOUNT_MAIN = ".vite/build/early-bootstrap-916-4f4944c883d1272a.js"
ACCOUNT_MENU = "webview/assets/async/905004.2a305a7244.js"
ACCOUNT_MAIN_PATCH = (
    (
        b'async request(e){let{hostId:t,request:r,retainResponse:i}=e,n=tI.qP(t)?ba.send(r)',
        b'async request(e){'
        b'if(e?.request?.method==="cpn/accountMenu"||this.connections.cpnAccountSwitcher?.isBusy()){'
        b'let reply;try{if(e.request.method!=="cpn/accountMenu")throw Error("Account change in progress");'
        b'await require("../../chat-pane-navigator-account-switcher.cjs").openAccountMenu('
        b'this.connections,e.hostId,this.window,e.request.params?.locale);'
        b'reply={id:e.request.id,result:{}}}catch{'
        b'reply={id:e.request.id,error:{code:-32000,message:"Account switching is unavailable"}}}'
        b'return Ek(e,reply)}'
        b'let{hostId:t,request:r,retainResponse:i}=e,n=tI.qP(t)?ba.send(r)',
    ),
    (
        b'codex_app.enabled=${null!=t}`]}(e)]}}async function eBS(',
        b'codex_app.enabled=${null!=t}`]}(e),'
        b'...require("../../chat-pane-navigator-account-switcher.cjs").accountFileOverrides(e.hostConfig)]}}'
        b'async function eBS(',
    ),
    (
        b'(e,t,r)=>!this.primaryWindows.has(e)||this.pageWindowOwners.has(e)?'
        b'(e.destroy(),Promise.resolve(null)):this.createNativeWindow({appearance:"primary",show:!1,'
        b'appServerEvents:this.getAppServerEvents(e.webContents.id)},{previous:e,url:t,blockRenderer:r})',
        b'(e,t,r)=>require("../../chat-pane-navigator-window-placement.cjs").splitChildren.get(e)?.()??'
        b'(!this.primaryWindows.has(e)||this.pageWindowOwners.has(e)?'
        b'(e.destroy(),Promise.resolve(null)):this.createNativeWindow({appearance:"primary",show:!1,'
        b'appServerEvents:this.getAppServerEvents(e.webContents.id)},{previous:e,url:t,blockRenderer:r}))',
    ),
    (
        b'q();let a=t.previous;if(null!=s&&a.isVisible())',
        b'q();let a=t.previous;if(process.platform==="linux"){'
        b'require("../../chat-pane-navigator-window-placement.cjs").showAccountReplacement(a,F);return F}'
        b'if(null!=s&&a.isVisible())',
    ),
)
ACCOUNT_MENU_PATCH = (
    (
        b'aAou(e,t,n){n.d(t,{ProfileDropdownItems:()=>nw});',
        b'aAou(e,t,n){'
        b'function cpnAccountRow(close,intl){return(0,a.jsx)(R.t,{onClick:()=>{close();'
        b'let server=ef.appServices?.appServer;Promise.resolve(server?.request({hostId:"local",request:{'
        b'id:"cpn-account-menu-"+Date.now(),method:"cpn/accountMenu",params:{locale:intl.locale}}}))'
        b'.then(reply=>reply?.[Symbol.dispose]?.()).catch(()=>{})},'
        + 'children:intl.locale?.startsWith("zh")?"切换账户…":"Switch account…"});}'.encode()
        + b'function cpnAccountItems(items,close,intl){return(0,a.jsxs)(a.Fragment,'
        b'{children:[items,cpnAccountRow(close,intl)]})}'
        b'n.d(t,{ProfileDropdownItems:()=>nw});',
    ),
    (
        b'embeddedMenu:ad,accountIcon:m,accountSwitcher:aj,additionalItems:l,analyticsItem:aL',
        b'embeddedMenu:ad,accountIcon:m,accountSwitcher:aj,additionalItems:cpnAccountItems(l,tI,nq),analyticsItem:aL',
    ),
    (
        b'td=(0,a.jsxs)(a.Fragment,{children:[ti,tc,tu]})',
        b'td=(0,a.jsxs)(a.Fragment,{children:[ti,tc,tu,cpnAccountRow(tI,nq)]})',
    ),
)
QUOTA_MAIN_PATCH = (
    (
        b'async request(e){if(e?.request?.method==="cpn/accountMenu"',
        b'async request(e){if(e?.request?.method==="cpn/quotaMenu"){'
        b'let quota=require("../../chat-pane-navigator-quota-source.cjs");'
        b'let handoff=require("../../chat-pane-navigator-native-handoff.cjs");'
        b'await quota.switchThread(this.connections,e.request.params??{},this.window,handoff);'
        b'return Ek(e,{id:e.request.id,result:{}})}'
        b'if(e?.request?.method==="cpn/accountMenu"',
    ),
    (
        b'transformOutgoingMessage:e=>{if("method"in e&&"account/rateLimitResetCredit/consume"===e.method',
        b'transformOutgoingMessage:r=>{if(!require("../../chat-pane-navigator-quota-source.cjs")'
        b'.matchesTurnSource(e,r))throw new tT.l("This conversation uses another Codex usage source.");'
        b'if((e==="local"||e==="cpn-cli-quota")&&!require("../../edit-access.cjs")'
        b'.editAccess.begin(e,e,"desktop",r))throw new tT.l("This conversation is being edited in CLI.");'
        b'if("method"in r&&"account/rateLimitResetCredit/consume"===r.method',
    ),
    (
        b'return d?.(e)??e},observeMcpMessage:',
        b'return d?.(r)??r},observeMcpMessage:',
    ),
    (
        b'observeMcpMessage:"local"===e?(e,t)=>{let r=async()=>{',
        b'observeMcpMessage:e==="local"||e==="cpn-cli-quota"?(message,t)=>{if(t==="cpn-edit"){'
        b'require("../../edit-access.cjs").editAccess.observe(e,e,message);return}'
        b'if(e!=="local")return;let r=async()=>{',
    ),
    (
        b'this.nativeBrowserThreadAccess.observeSent(e,r):this.nativeBrowserThreadAccess.observeReceived(e,r,e=>u.readThread(e))}:void 0,worktreeArchiveQueue:',
        b'this.nativeBrowserThreadAccess.observeSent(message,r):this.nativeBrowserThreadAccess.observeReceived(message,r,e=>u.readThread(e))}:void 0,worktreeArchiveQueue:',
    ),
    (
        b'getHostConfigForHostId(e){if("local"===e)return yV.a;',
        b'getHostConfigForHostId(e){if(e==="cpn-cli-quota"){'
        b'let client=this.appServerConnectionRegistry.getMaybeConnection(e);'
        b'return client?.hostConfig??{...yV.a,id:e,display_name:"Main CLI"}}'
        b'if("local"===e)return yV.a;',
    ),
    (
        b'createAppServerWindow(e,t){return new bE(e,',
        b'createAppServerWindow(e,t){let registry=this.appServerConnectionRegistry;'
        b'require("../../chat-pane-navigator-native-handoff.cjs").bindConnection(registry,async(hostId,threadId)=>{'
        b'let client=this.hostAppServerManagers.getCurrent(hostId)?.resource?.control?.openClient();'
        b'if(!client)return;try{await client.unsubscribeInactiveConversation(threadId)}'
        b'finally{client[Symbol.dispose]?.()}});'
        b'require("../../chat-pane-navigator-quota-source.cjs").bindQuotaHost(registry,{ensureCli:async()=>{'
        b'let id="cpn-cli-quota",client=registry.getMaybeConnection(id);'
        b'if(client?.getConnectionState()==="connected"&&this.hostAppServerManagers.getCurrent(id))return client;'
        b'if(!client){'
        b'client=this.createAppServerConnection(id,{...yV.a,id,display_name:"Main CLI"});'
        b'this.executionHostRegistry.add(id,client);registry.addConnection(id,client);'
        b'for(let[id,view]of this.registeredWindows)if("none"!==this.options.windowManager.getAppServerEvents(id))'
        b'client.registerWebviewWindow(view)}'
        b'await client.connect();for(let retry=0;retry<20;retry++){await this.hostAppServerManagers.refresh();'
        b'if(this.hostAppServerManagers.getCurrent(id))return client;await new Promise(resolve=>setTimeout(resolve,200))}'
        b'throw Error("CLI conversation manager unavailable")},readLocal:id=>registry.getConnection("local").sendAppServerRequest('
        b'"thread/read",{threadId:id,includeTurns:false},void 0,{timeoutMs:8000}),navigate:(wc,id,hostId,kind)=>'
        b'this.options.windowManager.sendMessageToWebContents(wc,dl("navigate",'
        b'{path:id==null?"/":kind==="chat"?"/c/"+id:tI.cb(id)+(hostId==="local"?"":"?hostId="+hostId)}))});return new bE(e,',
    ),
)
QUOTA_MENU_PATCH = (
    (
        b'function cpnAccountItems(items,close,intl)',
        b'function cpnQuotaRow(close,intl){'
        b'let candidates=[...document.querySelectorAll("[data-cpn-active-topic]")];'
        b'let ids=new Set(candidates.map(el=>el.dataset.cpnActiveTopic));'
        b'if(ids.size!==1||!document.querySelector("meta[name=cpn-native-handoff]"))return null;'
        b'let el=candidates[0];return(0,a.jsx)(R.t,{onClick:()=>{close();'
        b'let params={threadId:el.dataset.cpnActiveTopic,hostId:el.dataset.cpnQuotaHost??"local",locale:intl.locale};'
        b'Promise.resolve(ef.appServices?.appServer?.request({hostId:"local",request:{'
        b'id:"cpn-quota-menu-"+Date.now(),method:"cpn/quotaMenu",params}}))'
        b'.then(reply=>reply?.[Symbol.dispose]?.()).catch(()=>{})},'
        + 'children:intl.locale?.startsWith("zh")?"Codex 额度来源…":"Codex usage source…"});}'.encode()
        + b'function cpnAccountItems(items,close,intl)',
    ),
    (
        b'{children:[items,cpnAccountRow(close,intl)]}',
        b'{children:[items,cpnQuotaRow(close,intl),cpnAccountRow(close,intl)]}',
    ),
    (
        b'{children:[ti,tc,tu,cpnAccountRow(tI,nq)]}',
        b'{children:[ti,tc,tu,cpnQuotaRow(tI,nq),cpnAccountRow(tI,nq)]}',
    ),
)
RENDERER_DIR = "chat-pane-navigator"
RENDERER_FILES = (
    "chat-pane-navigator.js", "chat-pane-navigator.css", "panes.js", "workspace.js", "directory-list.js",
    "workspace-library-ui.js", "conversation-reading.js",
    "directory-appearance.js", "scroll-intent.js",
    "editor-fonts.js", "conversation-math.js", "chart-visibility.js", "viewport-work.js", "chart-axis.js",
    "quota-usage.js", "quota-label.js", "edit-control.js",
    "slash-commands.js",
    "code-visibility.js", "portal-zoom.js", "reading-anchor.js", "carousel-edges.js",
)
ARCHIVES = ("app.asar", "webview.asar")
ASAR_BLOCK_SIZE = 4 * 1024 * 1024
NATIVE_HELPERS = ("split.py", "pane_geometry.py", "x11_pane.py", "pane_drag.py")
CACHE_ARTIFACTS = (*ARCHIVES, *(f"runtime/{name}" for name in NATIVE_HELPERS))
CACHE_VERSIONS = 3
MODE_SWITCH_ASSET = "832345.2c90bbffe3.js"
MODE_SWITCH_DIGEST = "1a4d27fcdc94af1e003ece90f4d293088f85aca77cbbec34df5b59c586301c8a"
HOME_COMPOSER_ASSET = "667728.fe7ac65264.js"
HOME_COMPOSER_DIGEST = "2ccef604089539e6cefd4ce404a4810000c2fff31d48c3d7b1636abfd200b26b"
HOME_COMPOSER_PATCH = (
    (b'K,Y=(0,l.c)(83),{initialMode:J,routeProjectId:Q,workspaceAgent:et}',
     b'K,Y=(0,l.c)(84),{initialMode:J,routeProjectId:Q,workspaceAgent:et}'),
    (
        b'{pathname:eD,search:eG,hash:eF,key:eN}=eR;',
        b'{pathname:eD,search:eG,hash:eF,key:eN}=eR,'
        b'cpnHome=eD==="/"?eR.state?.cpnPaneHomeMode:void 0;',
    ),
    (
        b'eX=eJ.r()===eJ.O||eq?.mode==="work"||e$;',
        b'eX=(eJ.r()===eJ.O||eq?.mode==="work"||e$)&&cpnHome!=="codex";',
    ),
    (
        b'if(eS&&(tG=ei),e3.length>0)',
        b'if(eS&&(tG=ei),cpnHome==="codex"?tG="work":cpnHome==="work"&&tr?.draftKey!==ta&&(tG="chat"),e3.length>0)',
    ),
    (
        b'Y[75]!==et?(q=e=>{let t=tP?null:e,n=eV&&null==t,a=n?tN:{effectiveMode:tG,usesSharedHome:tR||"chat"===tG||tF,workModeEnabled:eX};',
        b'Y[75]!==et||Y[83]!==cpnHome?(q=e=>{let t=tP&&cpnHome!=="codex"?null:e,n=eV&&null==t,'
        b'a=n&&cpnHome==null?tN:{effectiveMode:tG,usesSharedHome:cpnHome==="codex"?!1:cpnHome==="work"||tR||"chat"===tG||tF,workModeEnabled:eX};',
    ),
    (b'Y[75]=et,Y[76]=q):q=Y[76]', b'Y[75]=et,Y[76]=q,Y[83]=cpnHome):q=Y[76]'),
)
PRESERVE_HOME_PREFERENCE = (
    (b':!q.preferWorkMode&&((q.prefillChatGptSystemHints?.length??0)>0?',
     b':q.cpnPaneHomeMode==null&&!q.preferWorkMode&&((q.prefillChatGptSystemHints?.length??0)>0?'),
)
MODE_SWITCH_HANDLER = (
    b'function Y(e,{codexLocalAccessStatus:t,currentMode:n,navigate:a,nextMode:r,openHome:s=!1,startNewConversation:o})'
    b'{let c="codex"===r&&(e.get(U.X)??n)==="work";if("codex"===r){switch(t){'
    b'case"loading":case"allowed":break;case"denied":{let t=e.get(v.x);a(l.p,{state:{returnLocation:t}});return}'
    b'case"error":return}U.U(e)}if(r===n&&!s){c&&Q(e,Promise.resolve());return}'
)
MODE_SWITCH_PATCH = (
    (
        b'n.d(t,{T:()=>ee,l:()=>H,Z:()=>V,V:()=>Z,k:()=>$,b:()=>X,a:()=>q,Q:()=>z,H:()=>Y,u:()=>J,n:()=>et});',
        b'n.d(t,{T:()=>ee,l:()=>H,Z:()=>V,V:()=>Z,k:()=>$,b:()=>X,a:()=>q,Q:()=>z,H:()=>Y,u:()=>J,n:()=>et,'
        b'cpnSidebarOverride:()=>cpnSidebarOverride,cpnSidebarMode:()=>cpnSidebarMode});',
    ),
    (
        b'let K=a.$(S.u,(e,t)=>e.signal$(null,null));function W(e)',
        b'let K=a.$(S.u,(e,t)=>e.signal$(null,null)),cpnSidebarReset=new WeakSet(),'
        b'cpnSidebarOverride=a.E(S.u,e=>e.signal$(null,null)), '
        b'cpnSidebarMode=a.l(S.u,(e,{get:t})=>e.derived$(null,()=>t(cpnSidebarOverride)??t(P.l)));function W(e)',
    ),
    (
        MODE_SWITCH_HANDLER,
        MODE_SWITCH_HANDLER.replace(
            b'{let c=',
            b'{let cpnKeepPanes=!s&&document.documentElement.matches('
            b'":is([data-cpn-active-pane],[data-local-chat-child]):not([data-local-pane-folded])");let c=',
            1,
        ).replace(
            b'case"denied":{let t=', b'case"denied":{if(cpnKeepPanes)return;let t=', 1,
        ).replace(
            b'}U.U(e)}if(r===n&&!s)',
            b'}if(!cpnKeepPanes)U.U(e)}'
            b'if(cpnKeepPanes){'
            b'let cpnNext=r===e.get(P.l)?null:r;'
            b'if(cpnNext!==e.get(cpnSidebarOverride)){'
            b'if(cpnNext!=null&&!cpnSidebarReset.has(e)){cpnSidebarReset.add(e);'
            b'window.addEventListener("cpn-reset-split-sidebar-mode",'
            b'()=>{cpnSidebarReset.delete(e);e.set(cpnSidebarOverride,null)},{once:true})}'
            b'e.set(cpnSidebarOverride,cpnNext)}'
            b'window.dispatchEvent(new CustomEvent("cpn-sidebar-mode-selected",{detail:r}));return}if(r===n&&!s)',
            1,
        ),
    ),
    (
        b'ez=tR.L(s.L(tB.l)),eH=tR.L(s.L(dj.X))??ez,e$=null;',
        b'ez=tR.L(s.L(tB.l)),cpnOverride=tR.L(s.L(iR.cpnSidebarOverride)),'
        b'cpnRouteMode=tR.L(s.L(dj.X)),eH=cpnOverride??cpnRouteMode??ez,e$=null;',
    ),
    (b'k=tR.L(s.L(tB.l)),R=c.y(!I&&nu)', b'k=tR.L(s.L(iR.cpnSidebarMode)),R=c.y(!I&&nu)'),
    (b'T=tR.L(s.L(tB.l)),k="work"===T', b'T=tR.L(s.L(iR.cpnSidebarMode)),k="work"===T'),
    (
        b'=>"work"===t(dj.X)||t(c3.e)?"work":"codex"===t(tB.l)?"codex":null)),uF=',
        b'=>t(iR.cpnSidebarOverride)??("work"===t(dj.X)||t(c3.e)?"work":"codex"===t(tB.l)?"codex":null))),uF=',
    ),
    (b'"work"===n(tB.l)&&!n(tY.P,"chats")', b'"work"===n(iR.cpnSidebarMode)&&!n(tY.P,"chats")'),
    (
        b'let m=E.a(e,"work"===r?E.O:E._);if(c&&Q(e,m),s)return void a("/");'
        b'let g=e.get(D.o);if(null!=g&&null!=u&&("work"===r||null!=F.O(g)))'
        b'{u.state?.sidebarThreadLocationId!=null&&a(i.Hb(u),{replace:!0,state:{...u.state,sidebarThreadLocationId:null}});return}',
        b'let m=E.a(e,"work"===r?E.O:E._);'
        b'if(document.documentElement.dataset.cpnProductMode=r,c&&Q(e,m),s)return void a("/");',
    ),
    (
        b'O=A||f?"codex":m,T="denied"!==j.status||"unsupported-surface"===j.reason,k=C||f||!1;return ',
        b'O=A||f?"codex":m,T="denied"!==j.status||"unsupported-surface"===j.reason,k=C||f||!1;'
        b'let cpnSidebarOverride=tR.L(s.L(iR.cpnSidebarOverride)),cpnNativeMode=tR.L(s.L(tB.l)), '
        b'cpnProductMode=cpnSidebarOverride==null||A||f?O:cpnNativeMode;'
        b'document.documentElement.dataset.cpnSidebarMode!==O&&(document.documentElement.dataset.cpnSidebarMode=O);'
        b'document.documentElement.dataset.cpnProductMode!==cpnProductMode&&'
        b'(document.documentElement.dataset.cpnProductMode=cpnProductMode);return ',
    ),
)
PANE_NAVIGATION_PATCH = (
    (
        b't=()=>eQ.j(_,{sidebarMode:x}),y[0]=_',
        b't=()=>{if(window.dispatchEvent(new Event("cpn-sidebar-new-chat",{cancelable:!0})))'
        b'eQ.j(_,{sidebarMode:x})},y[0]=_',
    ),
    (
        b'var dp=n("Q8aV"),df=n("dZk8"),dm=n("pasN"),dg=n("S99C");function dv()',
        b'var dp=n("Q8aV"),df=n("dZk8"),dm=n("pasN"),dg=n("S99C");'
        b'function cpnWorkspaceNavigation(store,navigate,status,homeMode){'
        b'(0,p.useLayoutEffect)(()=>{const root=document.documentElement;'
        b'if(homeMode==="work"||homeMode==="codex")root.dataset.cpnHomeMode=homeMode;'
        b'else delete root.dataset.cpnHomeMode},[homeMode]);'
        b'(0,p.useEffect)(()=>{'
        b'const sidebar=()=>{const mode=document.documentElement.dataset.cpnFocusedMode;'
        b'if(mode==="work"||mode==="codex")store.set(df.cpnSidebarOverride,mode)};'
        b'const reset=()=>store.set(df.cpnSidebarOverride,null);'
        b'const begin=({detail})=>{const current=store.get(dm.l),mode=detail??current;'
        b'if(mode!=="work"&&mode!=="codex")return;'
        b'if(mode==="codex"&&(status==="denied"||status==="error"))return df.H(store,{'
        b'codexLocalAccessStatus:status,currentMode:current,navigate,nextMode:mode,openHome:!0});'
        b'dp.startNewConversation(store,{activeProject:null,cpnPaneHomeMode:mode,'
        b'selectChat:mode==="work"})};'
        b'window.addEventListener("cpn-focus-sidebar-mode",sidebar);'
        b'window.addEventListener("cpn-reset-split-sidebar-mode",reset);'
        b'window.addEventListener("cpn-pane-new-chat",begin);sidebar();return()=>{'
        b'window.removeEventListener("cpn-focus-sidebar-mode",sidebar);'
        b'window.removeEventListener("cpn-reset-split-sidebar-mode",reset);'
        b'window.removeEventListener("cpn-pane-new-chat",begin)}},[store,navigate,status])}function dv()',
    ),
    (b'R.y(ts.V).status;o[0]!==u', b'R.y(ts.V).status;cpnWorkspaceNavigation(c,d,g,u==="/"?p?.cpnPaneHomeMode:null);o[0]!==u'),
)
PANE_NAVIGATION_IMPORT = (
    b'import { requestPaneHistory, requestSidebarPage, usePaneNavigationHandler, usePaneHistoryControls, '
    b'usePaneSidebarNavigate, usePaneSidebarDestinations } '
    b'from "../chat-pane-navigator/workspace.js";\n'
)
PANE_HISTORY_PATCH = (
    (
        b'sV.J("navigate-back",b),',
        b'sV.J("navigate-back",()=>requestPaneHistory("back",b)),',
    ),
    (
        b'sV.J("navigate-forward",x),',
        b'sV.J("navigate-forward",()=>requestPaneHistory("forward",x)),usePaneNavigationHandler(p,b,x,P),',
    ),
    (
        b'g=tR.L(s.W(tD.R,-1)),v=tR.L(s.W(tD.R,1)),y=c._(tM.X,"navigateBack")',
        b'[g,v]=usePaneHistoryControls(d,tR.L(s.W(tD.R,-1)),tR.L(s.W(tD.R,1))),y=c._(tM.X,"navigateBack")',
    ),
)
PANE_SIDEBAR_PATCH = (
    (
        b'let{destinations:D,returningHealth:F,shortcutAccessPending:U}=function({destinationDiscoveryEnabled:e,sidebarMode:t})',
        b'let{destinations:cpnDestinations,returningHealth:F,shortcutAccessPending:U}='
        b'function({destinationDiscoveryEnabled:e,sidebarMode:t})',
    ),
    (
        b'h=c.y(rr.n),f=s.g(p.u),m=u.Ic(),g=u.YW(),{pathname:v}=g,',
        b'h=c.y(rr.n),f=s.g(p.u),m=usePaneSidebarNavigate(d,u.Ic()),g=u.YW(),{pathname:v}=g,',
    ),
    (b'}(t),B=O?D:D.filter(({id:e})=>e===tz.Q',
     b'}(t),D=usePaneSidebarDestinations(d,cpnDestinations),B=O?D:D.filter(({id:e})=>e===tz.Q'),
    (
        b'onSelect:e=>{u?rU.o(g,o,{state:{...e,sidebarPrimaryContent:!0,entrypoint:"global",'
        b'mcpAppDeepLink:{path:[],query:[]}}}):rU.o(g,o,{state:{...e,sidebarPrimaryContent:!0}})},quickAction:a,',
        b'onSelect:e=>{let t={state:{...e,sidebarPrimaryContent:!0,...u?'
        b'{entrypoint:"global",mcpAppDeepLink:{path:[],query:[]}}:{}}};'
        b'if(requestSidebarPage(o,t))rU.o(g,o,t)},quickAction:a,',
    ),
)
READING_ANCHOR_ASSET = "841092.457e822f90.js"
READING_ANCHOR_DIGEST = "4bdf6d039fc4d909f1f579b8a88657ae3221a837cf6ab804d0a20db6c28aec36"
READING_ANCHOR_ALLOWED = b'tN&&rx.current?.routeBookmark==null&&"browser"!==rb.dataset.threadReading'
READING_ANCHOR_UPDATE = b"rA.current=null," + READING_ANCHOR_ALLOWED + b"&&!d()&&r9()"
CODEMIRROR_ASSET = "473403.79cff65f58.js"
CODEMIRROR_DIGEST = "c7247a426da9714396028161a606aa00375197476d21438f95edd6fd3fee6881"
EDITOR_FONT_READY = (
    b"(null==(e=document.fonts)?void 0:e.ready)&&document.fonts.ready.then("
    b'()=>{this.viewState.mustMeasureContent="refresh",this.requestMeasure()})'
)
CHAT_CODE_ASSET = "334777.31cbc7366e.js"
CHAT_CODE_DIGEST = "b16e6ee16e43938d97838204f8f56e606c380f2a183f1a5ea3fddbf58f38bd18"
CHAT_CODE_EDITOR = b"function ee(e){let t,a,s,o,i,l,d,m=(0,r.c)(30),"
CHAT_CODE_FALLBACK = b'children:[(0,n.jsx)("span",{hidden:!0,"data-search-result-pending":!0}),A]'
CHAT_CODE_RENDER = (
    b"children:(0,n.jsx)(Q,{autoFocus:!1,code:g,language:p,editorStateRef:x,wrapLines:b,onChange:w,onBlur:y})"
)
REPLY_MATH_ASSET = "897833.49f453380e.js"
REPLY_MATH_DIGEST = "7f0be053ee4c1887c9ca3b56f5dc029f642368926bdee5eb8925ede7d16621c0"
REPLY_MATH_RENDER = b"N.default.renderToString(T,"
DISPLAY_MATH_ASSET = "559373.2adc2009ca.js"
DISPLAY_MATH_DIGEST = "99a73199556ceb188a2d53d288988acf3883435faac88661568b2810cb8e79d7"
DISPLAY_MATH_RENDER = b"n.default.renderToString(e,{...i(t),throwOnError:a})"
MATH_SEARCH_ASSET = "317311.cfed706bc2.js"
MATH_SEARCH_DIGEST = "ada0db269c508e17dbcfc1e8172ffa30f52fbe3fbefeb007af3115c720a8c362"
# The observer still receives streaming mutations queued before or during expansion.
MATH_SEARCH_HELPERS = (
    b"const cpnMathChanges=new WeakMap;"
    b"const cpnSameNodes=(nodes,saved)=>nodes.length===saved.length&&saved.every((node,i)=>node===nodes[i]);"
    b"function cpnRememberMath(observer,element,signal,before){"
    b"let changes=cpnMathChanges.get(observer);if(!changes)cpnMathChanges.set(observer,changes=new WeakMap);"
    b"changes.set(element,{signal,before,after:Array.from(element.childNodes),expanded:false})}"
    b"function cpnIsMathChange(observer,record){if(record.type!==\"childList\")return false;"
    b"const changes=cpnMathChanges.get(observer),change=changes?.get(record.target);if(!change)return false;"
    b"const{signal,before,after}=change,{addedNodes,removedNodes}=record;"
    b"if(!change.expanded&&cpnSameNodes(removedNodes,before)&&cpnSameNodes(addedNodes,after)){"
    b"change.expanded=true;return true}"
    b"if(signal.aborted&&cpnSameNodes(removedNodes,after)&&cpnSameNodes(addedNodes,before)){"
    b"changes.delete(record.target);return true}return false}\n"
)
MATH_SEARCH_PATCH = (
    (
        b"v=async(e,t,l)=>{let r=K.current;if(null==r||null==z)return;",
        b"v=async(e,t,l)=>{let r=K.current;if(null==r||null==z)return;const cpnSignal=e,cpnObserver=t;",
    ),
    (
        b'async function(e,t){let l=e.querySelector(".katex-html"),r=e.dataset.mathSource;'
        b'if(null==l||null==r||0===t.length)return()=>t.map(()=>[]);'
        b'let{katex:o,mathOptions:i}=await Promise.all([n.e(990054),n.e(559373)]).then(()=>n("RlG8")),u=m(l)',
        b'async function(e,t){let l=e.querySelector(".katex-html"),r=e.dataset.mathSource;'
        b'if(null==r||0===t.length||null==l&&!e.querySelector(".conversation-mathml"))return()=>t.map(()=>[]);'
        b'let{katex:o,mathOptions:i}=await Promise.all([n.e(990054),n.e(559373)]).then(()=>n("RlG8"));'
        b'if(cpnSignal.aborted)return()=>t.map(()=>[]);'
        b'if(null==l){const cpnBefore=Array.from(e.childNodes);'
        b'l=restoreKaTeXForSearch(o,e,r,i(null!=e.querySelector(".katex-display")),cpnSignal);'
        b'if(null==l)return()=>t.map(()=>[]);cpnRememberMath(cpnObserver,e,cpnSignal,cpnBefore)}let u=m(l)',
    ),
    (
        b"r=new MutationObserver(t=>{for(let{target:l}of(c.m(t),r.takeRecords(),n?.abort(),t))",
        b"r=new MutationObserver(t=>{t=t.filter(record=>!cpnIsMathChange(r,record));if(!t.length)return;"
        b"for(let{target:l}of(c.m(t),r.takeRecords(),n?.abort(),t))",
    ),
)
CHAT_CHART_ASSET = "721120.294d28b665.js"
CHAT_CHART_DIGEST = "932903306c2cb5e2c04c6afbd96b451a599f6d971289080cc91dea9cb9c358c1"
CHAT_CHART_ENTRY = b"function H(e){let{data:t=[],series:n=[]"
CHAT_CHART_BOX_PROPS = b"}=i.c(e),eD=w&&E"
CHART_AXIS_ASSET = "325944.bf8d2b5c0c.js"
CHART_AXIS_DIGEST = "a23a40fbe27f857ea1da1e506310db041108819a6f35e59a19631a9c8861100e"
CHART_AXIS_PATCH = (
    (
        b"getCalculatedWidth:()=>{var t;return(e=>{var t=e.ticks,r=e.label,",
        b"getMeasurementElements:()=>[...Array.from(I.current||[]),e.labelRef?.current].filter(Boolean),"
        b"getCalculatedWidth:(cpnRead=e=>e.getBoundingClientRect().width)=>{var t;"
        b"return(e=>{var t=e.ticks,r=e.label,",
    ),
    (
        b"var t=e.getBoundingClientRect();t.width>o&&(o=t.width)}});var l=r?r.getBoundingClientRect().width:0;",
        b"var t=cpnRead(e);t>o&&(o=t)}});var l=r?cpnRead(r):0;",
    ),
    (
        b"var e=h.current;if(e){var r=e.getCalculatedWidth();Math.round(E.width)!==Math.round(r)&&w((0,o.Q)({id:t,width:r}))}",
        b"return measureChartAxis(()=>h.current,r=>{Math.round(E.width)!==Math.round(r)&&w((0,o.Q)({id:t,width:r}))});",
    ),
)
FLUID_ANIMATION_ASSET = "373554.899c1e1319.js"
FLUID_ANIMATION_DIGEST = "15212ca802215fdd8c5b5f653aad5324440607c9a0651c58b5d0c458cbadc4ac"
FLUID_ANIMATION_PATCH = (
    (
        b"c=!0===i.enableFluidStreamingAnimations;(0,h.useLayoutEffect)(()=>{if(r&&c)",
        b"c=!0===i.enableFluidStreamingAnimations,f=!0===i.animateStreamingReveal&&c,p=c&&(f||l);"
        b"(0,h.useLayoutEffect)(()=>{if(r&&p)",
    ),
    (b"}(r)},[r,c]);let f=!0===i.animateStreamingReveal&&c;", b"}(r)},[r,p]);"),
    (b"let p=c&&(f||l);(0,h.useEffect)", b"(0,h.useEffect)"),
)
DIL_SVG_ASSET = "858142.506e34038c.js"
DIL_SVG_DIGEST = "4ea40b11650203c1b26f60ba71cdee182ae1f8fe66bd3a5f030ec88536dc5dbe"
DIL_CAROUSEL_WATCH = b'?e:d)},i="u"<typeof ResizeObserver?null:new ResizeObserver(r),'
DIL_SVG_PATCH = (
    (
        b'function tz(e,t=0,n,r,i){let a=document.implementation.createHTMLDocument("").createElementNS(tT,"svg")',
        b'let cpnSvgDocument,cpnSvgSerializer;function tz(e,t=0,n,r,i){'
        b'let a=(cpnSvgDocument??=document.implementation.createHTMLDocument("")).createElementNS(tT,"svg")',
    ),
    (
        b"new XMLSerializer().serializeToString(a)}function tP(e)",
        b"(cpnSvgSerializer??=new XMLSerializer).serializeToString(a)}function tP(e)",
    ),
)
SVG_VISIBILITY_PATCH = (
    (
        b"let v=(0,s.useCallback)(function e(){if(!m.current||h.current||!p.current)return;",
        b"const cpnPermit=(0,s.useRef)(null),[cpnRevision,cpnResume]=(0,s.useReducer)(n=>n+1,0);"
        b"let v=(0,s.useCallback)(function e(){if(!m.current||h.current||!p.current)return;",
    ),
    (
        b"(0,s.useEffect)(()=>{p.current={svg:e,animateNewElements:!o&&(t||p.current?.animateNewElements===!0"
        b"||l&&null===c.current)},v()},[t,v,o,e,l]);",
        b"(0,s.useEffect)(()=>{"
        b"const draw=()=>{p.current={svg:e,animateNewElements:!o&&(t||p.current?.animateNewElements===!0"
        b"||l&&null===c.current)},v()};"
        b"const permitted=cpnPermit.current===e;cpnPermit.current=null;"
        b"if(t||l||permitted||!f.aspectRatio||f.viewBox!==e.props.viewBox||f.width!==e.props.width"
        b"||f.height!==e.props.height)return void draw();"
        b"p.current=null;"
        b"const cancel=watchNearConversation(u.current,()=>{cpnPermit.current=e;cpnResume()});"
        b"if(cancel)return cancel;draw()},[t,v,o,e,l,cpnRevision]);",
    ),
    (
        b"return{source:t,width:r,height:i,aspectRatio:function(e)",
        b"return{source:t,width:r,height:i,viewBox:n,aspectRatio:function(e)",
    ),
)
DIL_SIZE_SCOPE = b'"main .thread-scroll-container [data-dil-response]"'
POPOVER_SIZE_ASSET = "785732.ecbab5eec2.js"
POPOVER_SIZE_DIGEST = "fe1a68eb16b647c5affffbddddf2470e3bfbb4abe2f7e2275f8d57f2796ffa51"
PORTAL_ZOOM_ASSET = "9490.b2b8687b4a.js"
PORTAL_ZOOM_DIGEST = "b9092ef9bcfd04b69771e37b452646a00a75119996a804050dc84504ce50b5d6"
PORTAL_ZOOM_EFFECT = (
    b'if(null==j)return;let e=()=>{let e=String(j.currentCSSZoom??1);'
    b'j.style.getPropertyValue("--puik-portal-zoom")!==e&&j.style.setProperty("--puik-portal-zoom",e)};'
    b"e();let t=new MutationObserver(e);"
)
POPOVER_SIZE_READ = b"()=>{if(e){n({width:e.offsetWidth,height:e.offsetHeight});let t=new ResizeObserver(t=>"
MENU_PRESENCE_REF = b"if(e){let t=getComputedStyle(e);a.current=t,d.current=p(t)}else a.current=null;n(e)"
MENU_PRESENCE_INIT = (
    b"if(e){let t=getComputedStyle(e);a.current=t;"
    b'd.current=e.hasAttribute("data-radix-menu-content")&&e.getAttribute("data-state")==="open"'
    b'&&e.style.animationName==="none"?"none":p(t)}else a.current=null;n(e)'
)
SIDEBAR_MENU_ASSET = "829970.476db8ed4d.js"
SIDEBAR_MENU_DIGEST = "1642d53f8bfb87d725928b57ea1bc36d5f3749122c9734c2001b7cecd60ced17"
SIDEBAR_MENU_PATCH = (
    (
        b"defaultProp:!1,onChange:o,caller:p}),m=f(t);",
        b"defaultProp:!1,onChange:o,caller:p}),m=f(t),cpnSidebarTrigger=i.useRef(false);",
    ),
    (
        b"hasInteractedRef:_,children:",
        b"hasInteractedRef:_,cpnSidebarTrigger,children:",
    ),
    (
        b"c.hasInteractedRef.current=!0,E({x:e.clientX,y:e.clientY})",
        b'c.cpnSidebarTrigger.current=!!(document.getElementById("secondary-chat-tools")'
        b'&&e.target?.closest?.("#app-shell-sidebar .sidebar-item")),'
        b"c.hasInteractedRef.current=!0,E({x:e.clientX,y:e.clientY})",
    ),
    (
        b'{...a,...r,ref:t,side:"right",sideOffset:2,align:"start"',
        b'{...a,...r,cpnRemoveScrollBar:!o.cpnSidebarTrigger.current,'
        b'ref:t,side:"right",sideOffset:2,align:"start"',
    ),
    (
        b"disableOutsideScroll:v,...D",
        b"disableOutsideScroll:v,cpnRemoveScrollBar=true,...D",
    ),
    (
        b"children:(0,I.jsx)(q,{...v?{as:ee,allowPinchZoom:!0}:void 0",
        b"children:(0,I.jsx)(q,{...v?{as:ee,allowPinchZoom:!0,removeScrollBar:cpnRemoveScrollBar}:void 0",
    ),
)
DIL_RESPONSIVE_ASSET = "512623.49fc04485c.js"
DIL_RESPONSIVE_DIGEST = "d96549c537f2f04376b1b896da8605710faf6202c6a468d51d77d4fc9f707dbf"
DIL_TEXT_PROPS = (
    b'},k){let N=null!=f&&Number.isFinite(f)&&f>0?f:void 0;return{className:a.A("TextBase-j7QYeb",e)'
)
DIL_TEXT_RENDER = (
    b"function d(e){let t=(0,i.useRef)(null),n=(0,i.useContext)(l.E),a=(0,i.useContext)(l.q),"
    b'u={bold:null==e.weight?!0===e.strong||a.bold:"bold"===e.weight||"semibold"===e.weight,'
    b'italic:"italic"===e.fontStyle||a.italic,strikethrough:"line-through"===e.textDecoration||a.strikethrough,'
    b'underline:"underline"===e.textDecoration||a.underline},d=e.as;return(0,i.createElement)(d,'
    b"{...s(e,n),ref:t},(0,i.createElement)(l.o,{host:t,...u}),(0,r.jsx)(l.q.Provider,"
    b'{value:u,children:o.M(e.children,{reveal:"shimmer-text"!==e["data-d-component"]})}))}'
)
DIL_TEXT_RENDER_PATCH = (
    b"const cpnEmphasis=Array.from({length:16},(_,mask)=>Object.freeze("
    b"{bold:!!(mask&1),italic:!!(mask&2),strikethrough:!!(mask&4),underline:!!(mask&8)}));"
    b"function d(e){let t=(0,i.useRef)(null),n=(0,i.useContext)(l.E),a=(0,i.useContext)(l.q);"
    b'const bold=null==e.weight?!0===e.strong||a.bold:"bold"===e.weight||"semibold"===e.weight,'
    b'italic="italic"===e.fontStyle||a.italic,strikethrough="line-through"===e.textDecoration||a.strikethrough,'
    b'underline="underline"===e.textDecoration||a.underline,'
    b"u=cpnEmphasis[(bold?1:0)|(italic?2:0)|(strikethrough?4:0)|(underline?8:0)];"
    b"return(0,r.jsxs)(e.as,s(e,n,t,[(0,r.jsx)(l.o,{host:t,...u}),(0,r.jsx)(l.q.Provider,"
    b'{value:u,children:o.M(e.children,{reveal:"shimmer-text"!==e["data-d-component"]})})]))}'
)
DIL_RESPONSIVE_INIT = (
    b"[o,u]=(0,r.useState)(()=>l(i(e,{fallbackToWindow:n})));"
    b"return(0,r.useLayoutEffect)(()=>{if(!a||!e)return;"
)
DIL_RESPONSIVE_OBSERVER = (
    b'},[e,n,a]),(0,r.useEffect)(()=>{if(!e||"u"<typeof ResizeObserver)return;'
    b"let t=function(e){let t=null;function n(){t&&clearTimeout(t),t=window.setTimeout(()=>{e(),t=null},100)}"
    b"return n.cancel=()=>{t&&(clearTimeout(t),t=null)},n"
    b"}(()=>{let t=l(i(e,{fallbackToWindow:n}));u(e=>e.length===t.length&&e.every((e,n)=>e===t[n])?e:t)});"
    b"t();let r=new ResizeObserver(t);return r.observe(e),()=>{r.disconnect(),t.cancel()}},[e,n]),o"
)


class ArchiveError(ValueError):
    """The installed archive does not have a layout this release supports."""


def read_header(source):
    raw = source.read(16)
    if len(raw) != 16:
        raise ArchiveError("Incomplete ASAR header")
    marker, length, payload_length, json_length = struct.unpack("<IIII", raw)
    padding = -json_length % 4
    if (marker != 4 or not 8 <= length <= 64 * 1024 * 1024 or length % 4
            or payload_length + 4 != length or payload_length != 4 + json_length + padding):
        raise ArchiveError("Unsupported ASAR header")
    payload = source.read(json_length + padding)
    if len(payload) != json_length + padding or payload[json_length:] != b"\0" * padding:
        raise ArchiveError("Incomplete or invalid ASAR header payload")
    try:
        tree = json.loads(payload[:json_length])
    except (UnicodeError, ValueError) as error:
        raise ArchiveError("Invalid ASAR header JSON") from error
    return tree, 8 + length


def write_header(destination, tree):
    payload = json.dumps(tree, separators=(",", ":"), ensure_ascii=False).encode()
    padded = payload + b"\0" * (-len(payload) % 4)
    destination.write(struct.pack("<IIII", 4, len(padded) + 8, len(padded) + 4, len(payload)))
    destination.write(padded)


def read_entry(source, data_start, data_size, entry):
    if not isinstance(entry, dict) or entry.get("unpacked") or "files" in entry or "link" in entry:
        raise ArchiveError("Expected a packed ASAR member")
    offset, size = entry.get("offset"), entry.get("size")
    if not isinstance(offset, str) or not re.fullmatch(r"[0-9]{1,20}", offset) or type(size) is not int:
        raise ArchiveError("Invalid packed ASAR member offset or size")
    offset = int(offset)
    if size < 0 or offset + size > data_size:
        raise ArchiveError("ASAR member is outside the packed data")
    source.seek(data_start + offset)
    data = source.read(size)
    if len(data) != size:
        raise ArchiveError("Truncated packed ASAR member")
    return data


def directory_files(entry):
    if not isinstance(entry, dict) or not isinstance(entry.get("files"), dict):
        raise ArchiveError("Expected an ASAR directory")
    return entry["files"]


class BodyEndParser(HTMLParser):
    CDATA_CONTENT_ELEMENTS = (*HTMLParser.CDATA_CONTENT_ELEMENTS, "textarea", "title")

    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.ends = []

    def handle_endtag(self, tag):
        if tag == "body":
            self.ends.append(self.getpos())


def inject_html(page, include, name):
    parser = BodyEndParser()
    # Latin-1 preserves byte offsets, including when the page contains UTF-8.
    parser.feed(page.decode("latin-1"))
    parser.close()
    if len(parser.ends) != 1:
        raise ArchiveError(f"Unexpected ChatGPT page format: {name}")
    line, column = parser.ends[0]
    offset = sum(len(part) + 1 for part in page.split(b"\n", line - 1)[:-1]) + column
    return page[:offset] + include + page[offset:]


def account_patches(system_resources, *, handoff=False):
    # The two changes are coupled to the same verified desktop build.
    specifications = (
        ("app.asar", ACCOUNT_MAIN, "d3ff51426f8aa4e410a840a2ce9b436bbc24827c92edaa0316ee59e471139f74",
         ACCOUNT_MAIN_PATCH),
        ("webview.asar", ACCOUNT_MENU, "b75ae1c6ed665bed24b5ffdcb0177a380337e8338333027bfe9ce93decc9b84e",
         ACCOUNT_MENU_PATCH),
    )
    patches = {}
    for archive, name, digest, replacements in specifications:
        with (system_resources / archive).open("rb") as source:
            entry, start = read_header(source)
            size = source.seek(0, os.SEEK_END) - start
            for part in name.split("/"):
                entry = directory_files(entry).get(part)
                if entry is None:
                    return {}
            data = read_entry(source, start, size, entry)
        if sha256(data).hexdigest() != digest or any(data.count(old) != 1 for old, _ in replacements):
            return {}
        for old, new in replacements:
            data = data.replace(old, new, 1)
        if handoff:
            for old, new in QUOTA_MAIN_PATCH if archive == "app.asar" else QUOTA_MENU_PATCH:
                if data.count(old) != 1:
                    raise ArchiveError("当前客户端版本无法接入 Codex 额度来源切换。")
                data = data.replace(old, new, 1)
        patches[archive] = (name, data)
    return patches


def add_handoff_view_markers(data):
    if any(data.count(old) != 1 for old, _ in HANDOFF_VIEW_PATCH):
        raise ArchiveError("当前客户端版本无法识别正在打开的话题。")
    for old, new in HANDOFF_VIEW_PATCH:
        data = data.replace(old, new, 1)
    return data


def add_pane_view_markers(data):
    if any(data.count(anchor) != 1 for anchor, _ in PANE_VIEW_PATCH):
        raise ArchiveError("当前客户端版本无法识别分屏中的对话类型。")
    for anchor, marker in PANE_VIEW_PATCH:
        data = data.replace(anchor, anchor + marker, 1)
    return data


def isolate_product_mode(data, changes=MODE_SWITCH_PATCH):
    if any(data.count(old) != 1 for old, _ in changes):
        raise ArchiveError("当前客户端版本无法隔离 ChatGPT 与 Codex 模式视图。")
    for old, new in changes:
        data = data.replace(old, new, 1)
    return data


def mark_released_topics(data, project, status):
    old = b"delete e.passiveTurnId,e.threadRuntimeStatus=" + status + b"});"
    replacement = (
        old[:-3] + b';if("notLoaded"===' + status + b'.type&&e.cwd===' + project
        + b')e.resumeState="needs_resume"});'
    )
    if data.count(old) != 1:
        raise ArchiveError("当前客户端版本无法重新打开已交还的话题。")
    return data.replace(old, replacement, 1)


def retry_released_writer(data):
    # Reuse the native Retry callback after the process holding the lock exits.
    marker = b"[e,G,ew]),(0,m.useEffect)(()=>()=>{n?.onDispose(),eh.current=null"
    replacement = (
        b'[e,G,ew]),(0,m.useEffect)(()=>{if(G&&null!=e&&eu===e)'
        b'return cpnWatchWriterRelease(e,Z??"local",()=>{if(eh.current!==e)eM()})},[e,G,eu,Z]),'
        b'(0,m.useEffect)(()=>()=>{n?.onDispose(),eh.current=null'
    )
    if data.count(marker) != 1:
        raise ArchiveError("当前客户端版本无法恢复已释放的会话编辑权。")
    hook = b'import { watchWriterRelease as cpnWatchWriterRelease } from "../chat-pane-navigator/edit-control.js";\n'
    return hook + data.replace(marker, replacement, 1)


def quota_transport_patch(data):
    old = b'async connect(e){let t="local"===this.options.hostConfig.kind?'
    new = (
        b'async connect(e){if(this.options.hostConfig.id==="cpn-cli-quota"){'
        b'this.kind="websocket";return require("../../chat-pane-navigator-quota-source.cjs").connectCli('
        b'this.options.hostConfig,options=>new w.b(options),b.l)}'
        b'let t="local"===this.options.hostConfig.kind?'
    )
    local = b'return this.kind="stdio",new G({...r,args:[...r.args,...i??[]]},this.ioStatsTracker,e)'
    guarded = (
        b'this.kind="stdio";let connection=new G({...r,args:[...r.args,...i??[]]},this.ioStatsTracker,e);'
        b'return this.options.hostConfig.id==="local"?'
        b'require("../../chat-pane-navigator-quota-source.cjs").guardLocal(connection,b.l):connection'
    )
    # The native app-server worker has its own module instance. Use the same
    # main-process callbacks it already uses to prepare and observe requests.
    worker = (
        (
            b'c=new Set,d={...n,getRemoteConnectionMaxRetryAttempts:',
            b'c=new Set,cpnEdits=require("../../edit-access.cjs").desktopWorkerEdits(n.hostConfig.id),'
            b'd={...n,getRemoteConnectionMaxRetryAttempts:',
        ),
        (
            b'prepareDesktopRequest:(e,t)=>{if(["thread/start","thread/resume"',
            b'prepareDesktopRequest:(e,t)=>{if(cpnEdits?.handles(e.method)||["thread/start","thread/resume"',
        ),
        (
            b'cP(h)||this.options.observeMcpMessage?.(h,"sent")',
            b'this.options.observeMcpMessage?.(h,"sent")',
        ),
        (
            b'observeMcpMessage:n.observeBrowserMessages?(e,t)=>{if("sent"===t',
            b'observeMcpMessage:n.observeBrowserMessages?(e,t)=>{'
            b'let cpnMessage=cpnEdits?.message(e,t);'
            b'if(cpnMessage)this.#eC(i.observeBrowserMessage(cpnMessage,"cpn-edit"));'
            b'if("sent"===t',
        ),
    )
    changes = ((old, new), (local, guarded), *worker)
    if sha256(data).hexdigest() != QUOTA_TRANSPORT_DIGEST or any(data.count(old) != 1 for old, _ in changes):
        raise ArchiveError("当前客户端版本无法连接主 CLI 的 Unix 套接字。")
    for old, new in changes:
        data = data.replace(old, new, 1)
    return data


def register_cli_quota_view(data):
    old = b'function K(e){let t=S.appServices.appServerManagers;if(null==t)'
    new = (
        b'function K(e){let t=S.appServices.appServerManagers;'
        b'if(document.querySelector("meta[name=cpn-native-handoff]")){'
        b'let keepCli=()=>e.watch(({get})=>{if(!get(f.D).includes("cpn-cli-quota"))'
        b'queueMicrotask(()=>e.set(f.D,ids=>ids.includes("cpn-cli-quota")?ids:[...ids,"cpn-cli-quota"]))});'
        b'if(window.cpnQuotaSource?.hasCliPreference())keepCli();else '
        b'window.addEventListener("cpn-cli-quota-visible",keepCli,{once:true})}'
        b'if(null==t)'
    )
    if data.count(old) != 1:
        raise ArchiveError("当前目录无法登记 CLI 会话视图。")
    data = data.replace(old, new, 1)
    old = b'if(n===H.f||s.qP(n))return{hostId:n,status:"recovering"};'
    new = b'if(n===H.f||s.qP(n)||n==="cpn-cli-quota")return{hostId:n,status:"recovering"};'
    if data.count(old) != 1:
        raise ArchiveError("当前客户端无法识别已保存的额度来源。")
    return data.replace(old, new, 1)


def restore_quota_route(data):
    old = b'let i=new URLSearchParams(n),r=N(i),o=null==l?i.get("hostId"):a.nV;'
    new = (
        b'let i=new URLSearchParams(n),o=null==l?i.get("hostId"):a.nV;'
        b'if(null==l&&(o==null||o==="local"||o==="cpn-cli-quota")){'
        b'let preferred=window.cpnQuotaSource?.hostFor(a.uL(_));if(preferred!=null){'
        b'o=preferred;if(o==="local")i.delete("hostId");else i.set("hostId",o);'
        b'let query=i.toString();n=query?"?"+query:""}}let r=N(i);'
    )
    if data.count(old) != 1:
        raise ArchiveError("当前客户端无法恢复会话的额度来源。")
    return data.replace(old, new, 1)


def apply_quota_patch(data, changes, component):
    for old, new in changes:
        if data.count(old) != 1:
            raise ArchiveError(f"当前客户端无法适配 {component} 的额度来源。")
        data = data.replace(old, new, 1)
    return data


def use_desktop_worktree_root(data):
    changes = (
        (
            b'worktreeRoot:nC.K({agentAccess:"read-write",default:"",'
            b'description:"Directory where Codex creates managed git worktrees",key:"git-worktree-root",',
            b'worktreeRoot:nC.K({agentAccess:"read-write",'
            b'default:require("../../shared-session-home.cjs").desktopWorktreeRoot(process.env),'
            b'description:"Directory where Codex creates managed git worktrees",key:"git-worktree-root",',
        ),
        (
            b'worktreesRoot:t.success?t.data:nR.worktreeRoot.default,',
            b'worktreesRoot:t.success&&t.data.trim()?t.data:nR.worktreeRoot.default,',
        ),
    )
    if any(data.count(old) != 1 for old, _ in changes):
        raise ArchiveError("当前客户端无法为共用会话选择 Git 工作树路径。")
    for old, new in changes:
        data = data.replace(old, new, 1)
    return data


def label_quota_title(data):
    changes = (
        (
            b'n.d(t,{},{Y:function(e){let t,n=(0,l.c)(3),{children:r}=e,i=s.y(u.E);',
            b'var cpnTitleThreadStore=n("Biv6");'
            b'n.d(t,{},{Y:function(e){let t,n=(0,l.c)(3),{children:r}=e,i=s.y(u.E);',
        ),
        (
            b'M=(0,l.c)(48),{title:C,project:k,hasMenu:S,localThreadId:N,',
            b'M=(0,l.c)(52),{title:C,project:k,hasMenu:S,localThreadId:N,',
        ), (
            b'let U=B??void 0;return M[6]!==z',
            b'let U=B??void 0,cpnThreadHost=s._(cpnTitleThreadStore.n9,N),'
            b'cpnHost=window.cpnQuotaSource?(null!=N?(window.cpnQuotaSource.hostFor(N)??cpnThreadHost):"chatgpt"):null,'
            b'cpnQuotaHost=cpnHost==="local"||cpnHost==="cpn-cli-quota"||cpnHost==="chatgpt"?cpnHost:null;'
            b'return M[48]!==cpnQuotaHost||M[6]!==z',
        ), (
            b'M[26]!==k?(b=null!=N?',
            b'M[26]!==k||M[49]!==cpnQuotaHost?(b=cpnQuotaHost==="cpn-cli-quota"?null:null!=N?',
        ), (
            b'M[26]=k,M[27]=b):b=M[27],x=G&&',
            b'M[26]=k,M[27]=b,M[49]=cpnQuotaHost):b=M[27],x=G&&',
        ), (
            b'M[18]=x,M[19]=y):(g=M[15]',
            b'M[18]=x,M[19]=y,M[48]=cpnQuotaHost):(g=M[15]',
        ), (
            b'M[46]!==v?(I=(0,a.jsxs)("div",{className:g,children:[p,b,x,v,j,T,w]}),M[39]=j,',
            b'M[46]!==v||M[50]!==cpnQuotaHost||M[51]!==N?(I=(0,a.jsxs)("div",{className:g,children:[p,b,x,v,j,'
            b'cpnQuotaHost&&(0,a.jsx)(cpnQuotaHost==="chatgpt"?"span":"button",{"data-cpn-quota-label":cpnQuotaHost,'
            b'"data-cpn-quota-thread":N??void 0,type:N==null?void 0:"button","aria-haspopup":N==null?void 0:"dialog",'
            b'className:"mx-1.5 shrink-0 rounded-md border border-token-border px-1.5 text-xs text-secondary",'
            + 'children:document.documentElement.lang.startsWith("zh")?(cpnQuotaHost==="cpn-cli-quota"?"主 CLI 额度":"独立账号额度")'.encode()
            + b':(cpnQuotaHost==="cpn-cli-quota"?"Main CLI usage":"Desktop usage")}),T,w]}),'
            b'M[50]=cpnQuotaHost,M[51]=N,M[39]=j,',
        ),
    )
    return apply_quota_patch(data, changes, "会话标题")


def label_alternate_quota_title(data):
    changes = (
        (
            b'n.d(t,{},{Y:function(e){let t,n=(0,l.c)(3),{children:a}=e,i=o.y(c.E);',
            b'var cpnTitleThreadStore=n("Biv6");'
            b'n.d(t,{},{Y:function(e){let t,n=(0,l.c)(3),{children:a}=e,i=o.y(c.E);',
        ),
        (
            b'C=(0,l.c)(48),{title:j,project:P,hasMenu:R,localThreadId:S,',
            b'C=(0,l.c)(52),{title:j,project:P,hasMenu:R,localThreadId:S,',
        ), (
            b'let L=B??void 0;return C[6]!==q',
            b'let L=B??void 0,cpnThreadHost=o._(cpnTitleThreadStore.n9,S),'
            b'cpnHost=window.cpnQuotaSource?(null!=S?(window.cpnQuotaSource.hostFor(S)??cpnThreadHost):"chatgpt"):null,'
            b'cpnQuotaHost=cpnHost==="local"||cpnHost==="cpn-cli-quota"||cpnHost==="chatgpt"?cpnHost:null;'
            b'return C[48]!==cpnQuotaHost||C[6]!==q',
        ), (
            b'C[26]!==P?(v=null!=S?',
            b'C[26]!==P||C[49]!==cpnQuotaHost?(v=cpnQuotaHost==="cpn-cli-quota"?null:null!=S?',
        ), (
            b'C[26]=P,C[27]=v):v=C[27],b=F&&',
            b'C[26]=P,C[27]=v,C[49]=cpnQuotaHost):v=C[27],b=F&&',
        ), (
            b'C[18]=b,C[19]=I):(g=C[15]',
            b'C[18]=b,C[19]=I,C[48]=cpnQuotaHost):(g=C[15]',
        ), (
            b'C[46]!==y?(k=(0,r.jsxs)("div",{className:g,children:[m,v,b,y,w,x,T]}),C[39]=w,',
            b'C[46]!==y||C[50]!==cpnQuotaHost||C[51]!==S?(k=(0,r.jsxs)("div",{className:g,children:[m,v,b,y,w,'
            b'cpnQuotaHost&&(0,r.jsx)(cpnQuotaHost==="chatgpt"?"span":"button",{"data-cpn-quota-label":cpnQuotaHost,'
            b'"data-cpn-quota-thread":S??void 0,type:S==null?void 0:"button","aria-haspopup":S==null?void 0:"dialog",'
            b'className:"mx-1.5 shrink-0 rounded-md border border-token-border px-1.5 text-xs text-secondary",'
            + 'children:document.documentElement.lang.startsWith("zh")?(cpnQuotaHost==="cpn-cli-quota"?"主 CLI 额度":"独立账号额度")'.encode()
            + b':(cpnQuotaHost==="cpn-cli-quota"?"Main CLI usage":"Desktop usage")}),x,T]}),'
            b'C[50]=cpnQuotaHost,C[51]=S,C[39]=w,',
        ),
    )
    return apply_quota_patch(data, changes, "应用标题栏")


def use_composer_quota(data):
    changes = (
        (
            b'function ct(e){let t,n,l,r,i,s,d,c=(0,a.c)(23),',
            b'let cpnCliUsage=L.O(D.u,({hostId,threadId})=>({'
            b'queryKey:["cpn-cli-composer-usage",hostId,threadId],'
            b'enabled:hostId==="cpn-cli-quota"&&null!=threadId&&!!window.cpnQuotaSource,'
            b'staleTime:15000,retry:1,retryDelay:300,refetchOnWindowFocus:true,refetchInterval:60000,'
            b'queryFn:async()=>{let status=await window.cpnQuotaSource.readCliUsage(threadId);'
            b'if(!status)throw Error("CLI usage is not available");return composerQuotaFromCli(status)}}));'
            b'function ct(e){let t,n,l,r,i,s,d,c=(0,a.c)(24),',
        ),
        (
            b'{conversationId:u,threadId:m,onClose:p}=e,h=L.y(tc.Q)??null,{activeMode:g}=dJ.c(u),'
            b'f=g?.settings.model??null,v=L._(C.u,u),b=L._(C.L1,u)??m;',
            b'{conversationId:u,threadId:m,onClose:p}=e,'
            b'v=L._(C.n9,u),localUsage=L.y(tc.Q)??null,'
            b'cliUsage=L._(cpnCliUsage,{hostId:v,threadId:u})?.data??null,'
            b'h=v==="cpn-cli-quota"?cliUsage:localUsage,{activeMode:g}=dJ.c(u),'
            b'f=g?.settings.model??null,b=L._(C.L1,u)??m;',
        ),
        (
            b'c[20]!==b||c[21]!==s?(d=(0,o.jsx)(d7,{sessionId:b,threadIds:s,contextUsage:y,rateLimitRows:l,alertData:I,onClose:p}),c[16]=I,',
            b'c[20]!==b||c[21]!==s||c[23]!==v?(d=(0,o.jsx)(d7,{sessionId:b,threadIds:s,contextUsage:y,'
            b'rateLimitRows:l,alertData:I,onClose:p,quotaHost:v}),c[23]=v,c[16]=I,',
        ),
        (
            b'contextUsage:f,rateLimitRows:v,alertData:b,onClose:w}=e,x=h.A(),y=[],I=(e,t)=>{y.push({key:`${y.length}-line`,label:e,value:t})},',
            b'contextUsage:f,rateLimitRows:v,alertData:b,onClose:w,quotaHost}=e,x=h.A(),y=[],I=(e,t)=>{y.push({key:`${y.length}-line`,label:e,value:t})};'
            b'if(window.cpnQuotaSource&&(quotaHost==="local"||quotaHost==="cpn-cli-quota")){'
            + 'let zh=x.locale.startsWith("zh");I(zh?"额度来源":"Usage source",quotaHost==="cpn-cli-quota"?(zh?"主 CLI 账号":"Main CLI account"):(zh?"独立桌面账号":"Independent desktop account"))}'.encode()
            + b'let ',
        ),
        (
            b'gap-x-4 gap-y-1 @sm:grid-cols-[max-content_minmax(0,1fr)]",children:E}',
            b'gap-x-4 gap-y-1 @sm:grid-cols-[max-content_minmax(0,1fr)]","data-cpn-status-source":quotaHost,children:E}',
        ),
        (
            b'{hostId:u,selectedModel:m}=e,p=void 0===u?"local":u,',
            b'{hostId:u,selectedModel:m,threadId:quotaThreadId}=e,p=void 0===u?"local":u,',
        ),
        (
            b'I=L.y(tc.Q),C=L.y(oY.U),',
            b'localUsage=L.y(tc.Q),cliUsage=L._(cpnCliUsage,{hostId:p,threadId:quotaThreadId})?.data??null,'
            b'I=p==="cpn-cli-quota"?cliUsage:localUsage,C=L.y(oY.U),',
        ),
        (
            b'S=g??null,M=L._(o$.U,S),',
            b'S=p==="cpn-cli-quota"?null:g??null,M=L._(o$.U,S),',
        ),
        (
            b'}({hostId:T.hostId,selectedModel:N}),H=',
            b'}({hostId:T.hostId,selectedModel:N,threadId:T.conversationId}),H=',
        ),
    )
    return (
        b'import { composerQuotaFromCli } from "../chat-pane-navigator/quota-usage.js";\n'
        + apply_quota_patch(data, changes, "Codex 输入区")
    )


def route_slash_commands(data):
    old = b'M=o.l(I.P,(e,{get:t})=>e.derived$(null,()=>v(t(m),t(p)?.commands??[],t(A))))'
    new = (
        b'M=o.l(I.P,(e,{get:t,scope})=>e.derived$(null,()=>{'
        b'let commands=v(t(m),t(p)?.commands??[],t(A));if(!window.cpnQuotaSource)return commands;'
        b'let thread=scope?.value?.conversationId;'
        b'let host=window.cpnQuotaSource.hostFor(thread)??t(i("Biv6").n9,thread);'
        b'return commandsForQuotaSource(commands,host,document.documentElement.lang)}))'
    )
    return (
        b'import { commandsForQuotaSource } from "../chat-pane-navigator/slash-commands.js";\n'
        + apply_quota_patch(data, ((old, new),), "Codex 斜杠命令")
    )


def gate_desktop_artifact_commands(data, alternate=False):
    if alternate:
        changes = (
            (
                b'var M=a("Sd8U"),A=a("v2mk"),S=a("By8V");function j(e)',
                b'var M=a("Sd8U"),A=a("v2mk"),S=a("By8V"),cpnThreads=a("Biv6");function j(e)',
            ),
            (
                b'let Q=a,Z=r.y(W&&!Q&&("/"===V||W.dialogOpen)?C:null),',
                b'let Q=a,cpnThread=D.value.conversationId,cpnNativeHost=r._(cpnThreads.n9,cpnThread),'
                b'cpnHost=window.cpnQuotaSource?.hostFor(cpnThread)??cpnNativeHost,'
                b'Z=r.y(cpnHost!=="cpn-cli-quota"&&W&&!Q&&("/"===V||W.dialogOpen)?C:null),',
            ),
        )
    else:
        changes = (
            (
                b'var I=n("Sd8U"),T=n("v2mk"),_=n("By8V");function A(e)',
                b'var I=n("Sd8U"),T=n("v2mk"),_=n("By8V"),cpnThreads=n("Biv6");function A(e)',
            ),
            (
                b'let J=n,Y=i.y(W&&!J&&("/"===K||W.dialogOpen)?S:null),',
                b'let J=n,cpnThread=B.value.conversationId,cpnNativeHost=i._(cpnThreads.n9,cpnThread),'
                b'cpnHost=window.cpnQuotaSource?.hostFor(cpnThread)??cpnNativeHost,'
                b'Y=i.y(cpnHost!=="cpn-cli-quota"&&W&&!J&&("/"===K||W.dialogOpen)?S:null),',
            ),
        )
    return apply_quota_patch(data, changes, "斜杠菜单的桌面创作命令")


def build(source, destination, archive, assets, account_patch=None):
    """Append only the project files and preserve the original packed data."""
    tree, start = read_header(source)
    size = source.seek(0, os.SEEK_END) - start
    if size < 0:
        raise ArchiveError("Truncated ASAR archive")
    length = size
    additions = []

    def register(files, name, data):
        nonlocal length
        digest = sha256(data).hexdigest()
        buffer = memoryview(data)
        blocks = [
            sha256(buffer[offset:offset + ASAR_BLOCK_SIZE]).hexdigest()
            for offset in range(0, len(buffer), ASAR_BLOCK_SIZE)
        ] if len(buffer) > ASAR_BLOCK_SIZE else [digest]
        files[name] = {
            "offset": str(length),
            "size": len(data),
            "integrity": {
                "algorithm": "SHA256",
                "hash": digest,
                "blockSize": ASAR_BLOCK_SIZE,
                "blocks": blocks,
            },
        }
        length += len(data)
        additions.append(data)

    root = directory_files(tree)
    shared_project = assets.get("handoff-project")
    if account_patch is not None:
        filename, data = account_patch
        *parents, name = filename.split("/")
        target = root
        for parent in parents:
            target = directory_files(target[parent])
        register(target, name, data)
    if archive == "app.asar":
        package = json.loads(read_entry(source, start, size, root.get("package.json")))
        if not isinstance(package, dict) or package.get("main") != BOOTSTRAP or package.get("type") == "module":
            raise ArchiveError("Unexpected ChatGPT desktop entry point")
        parent = tree
        for part in BOOTSTRAP.split("/"):
            parent = directory_files(parent).get(part)
        bootstrap = read_entry(source, start, size, parent)
        entries = (*ELECTRON_ENTRIES, *ACCOUNT_ENTRIES) if account_patch else ELECTRON_ENTRIES
        if shared_project:
            entries = (*entries, HANDOFF_ENTRY, QUOTA_ENTRY, *EDIT_ENTRIES)
            vite, build_dir, name = HANDOFF_HOST_ASSET.split("/")
            modules = directory_files(directory_files(root[vite])[build_dir])
            register(modules, Path(BOOTSTRAP).name, use_desktop_worktree_root(bootstrap))
            data = read_entry(source, start, size, modules.get(name))
            if sha256(data).hexdigest() != HANDOFF_HOST_DIGEST:
                raise ArchiveError("桌面后端版本无法更新会话打开状态。")
            register(modules, name, mark_released_topics(data, shared_project, b"a"))
            transport = read_entry(source, start, size, modules.get(QUOTA_TRANSPORT))
            register(modules, QUOTA_TRANSPORT, quota_transport_patch(transport))
        for name, path in entries:
            if name in root:
                raise ArchiveError(f"ASAR member already exists: {name}")
            register(root, name, assets[path])
        package["main"] = MAIN_ENTRY
        register(root, "package.json", json.dumps(package, ensure_ascii=False).encode())
    elif archive == "webview.asar":
        web = directory_files(root.get("webview"))
        web_assets = directory_files(web.get("assets"))
        if RENDERER_DIR in web_assets:
            raise ArchiveError(f"ASAR member already exists: {RENDERER_DIR}")
        injected = {}
        web_assets[RENDERER_DIR] = {"files": injected}
        for name in RENDERER_FILES:
            register(injected, name, assets[f"renderer/{name}"])

        modules = directory_files(web_assets["async"]) if "async" in web_assets else {}

        def recognized_module(name, digest):
            entry = modules.get(name)
            if entry is None or isinstance(entry, dict) and entry.get("unpacked"):
                return b""
            data = read_entry(source, start, size, entry)
            return data if sha256(data).hexdigest() == digest else b""

        mode_switch = recognized_module(MODE_SWITCH_ASSET, MODE_SWITCH_DIGEST)
        popover = recognized_module(POPOVER_SIZE_ASSET, POPOVER_SIZE_DIGEST)
        home_composer = recognized_module(HOME_COMPOSER_ASSET, HOME_COMPOSER_DIGEST)
        scoped_home_mode = bool(mode_switch and popover and home_composer)
        if mode_switch:
            updated_mode_switch = isolate_product_mode(mode_switch)
            if scoped_home_mode:
                updated_mode_switch = isolate_product_mode(updated_mode_switch, PANE_NAVIGATION_PATCH)
                updated_mode_switch = isolate_product_mode(updated_mode_switch, PANE_HISTORY_PATCH)
                updated_mode_switch = PANE_NAVIGATION_IMPORT + isolate_product_mode(updated_mode_switch, PANE_SIDEBAR_PATCH)
                register(modules, HOME_COMPOSER_ASSET, isolate_product_mode(home_composer, HOME_COMPOSER_PATCH))
            register(modules, MODE_SWITCH_ASSET, updated_mode_switch)

        view = recognized_module(HANDOFF_VIEW_ASSET, HANDOFF_VIEW_DIGEST)
        if shared_project:
            view = add_handoff_view_markers(view)
        if view:
            register(modules, HANDOFF_VIEW_ASSET, add_pane_view_markers(view))

        if shared_project:
            writer_conflict = recognized_module(WRITER_CONFLICT_ASSET, WRITER_CONFLICT_DIGEST)
            if writer_conflict:
                register(modules, WRITER_CONFLICT_ASSET, retry_released_writer(writer_conflict))
            title_asset = "619901.a67f4a78c8.js"
            title = recognized_module(title_asset, "0e6c198f2ce088e190eec4b0ced9d8c13c013cb9739a993b7909a120d1e50618")
            register(modules, title_asset, label_quota_title(title))
            alternate = "964296.30c8f74679.js"
            title = recognized_module(alternate, "7bf306d9b6d882b4c47b07f8cab7210efc43888b776ab62f0a5e19dcdad7b4a5")
            register(modules, alternate, label_alternate_quota_title(title))
            composer_asset = "76875.aac7dad38d.js"
            composer = recognized_module(composer_asset, "940333eef346052486b35ae0eba9dbbccc28368dc761becbebe343eedf8b9f73")
            register(modules, composer_asset, use_composer_quota(composer))
            slash_asset = "737421.5886e8b197.js"
            slash = recognized_module(slash_asset, "9bf5c50e14b1d8830b02f1e39b6893bba576281e1fce45b24a7812e35fcd6667")
            register(modules, slash_asset, route_slash_commands(slash))
            artifacts = (
                ("508658.3b4ca91837.js", "baf20da9ecfdbf6b41a6406a9ac29bc5436ec34378f12575e5e45b65f8eef2fe", False),
                ("914003.8ddcffb6a8.js", "1975fb15093c38ce87dbfa0cdde292f57facff1221c5c021c627270501a8d689", True),
            )
            for name, digest, alternate in artifacts:
                register(modules, name, gate_desktop_artifact_commands(recognized_module(name, digest), alternate))

        # This packaged editor reads fonts.ready synchronously in every constructor.
        editor = recognized_module(CODEMIRROR_ASSET, CODEMIRROR_DIGEST)
        if editor.count(EDITOR_FONT_READY) == 1:
            editor_import = b'import { refreshEditorFonts } from "../chat-pane-navigator/editor-fonts.js";\n'
            patched = editor.replace(EDITOR_FONT_READY, b"refreshEditorFonts(this)", 1)
            register(modules, CODEMIRROR_ASSET, editor_import + patched)

        # Keep historical code available as text and mount the existing editable
        # surface only as its code pane approaches the conversation viewport.
        code = recognized_module(CHAT_CODE_ASSET, CHAT_CODE_DIGEST)
        if code.count(CHAT_CODE_EDITOR) == code.count(CHAT_CODE_FALLBACK) == code.count(CHAT_CODE_RENDER) == 1:
            preview = b'f?A:(0,n.jsx)("div",{className:"cpn-code-editor-preview",children:A})'
            mount = (
                b"children:(0,n.jsx)(cpnCodeEditor,{anchor:k,eager:f,"
                b"editorProps:{autoFocus:!1,code:g,language:p,editorStateRef:x,wrapLines:b,onChange:w,onBlur:y}})"
            )
            code = code.replace(CHAT_CODE_EDITOR, b"const cpnCodeEditor=createNearCodeEditor(u,Q);" + CHAT_CODE_EDITOR, 1)
            code = code.replace(CHAT_CODE_FALLBACK, CHAT_CODE_FALLBACK[:-2] + preview + b"]", 1)
            code = code.replace(CHAT_CODE_RENDER, mount, 1)
            code_import = b'import { createNearCodeEditor } from "../chat-pane-navigator/code-visibility.js";\n'
            register(modules, CHAT_CODE_ASSET, code_import + code)

        # Scope MathML output to this Markdown renderer's formula calls.
        math_import = b'import { renderConversationMath } from "../chat-pane-navigator/conversation-math.js";\n'
        reply_math = recognized_module(REPLY_MATH_ASSET, REPLY_MATH_DIGEST)
        if reply_math.count(REPLY_MATH_RENDER) == 2:
            patched = reply_math.replace(REPLY_MATH_RENDER, b"renderConversationMath(N.default,T,")
            register(modules, REPLY_MATH_ASSET, math_import + patched)

        # Older replies also use the lazily loaded read-only math renderer.
        display_math = recognized_module(DISPLAY_MATH_ASSET, DISPLAY_MATH_DIGEST)
        math_search = recognized_module(MATH_SEARCH_ASSET, MATH_SEARCH_DIGEST)
        if display_math.count(DISPLAY_MATH_RENDER) == 1 and all(
            math_search.count(marker) == 1 for marker, _ in MATH_SEARCH_PATCH
        ):
            patched = display_math.replace(
                DISPLAY_MATH_RENDER, b"renderConversationMath(n.default,e,{...i(t),throwOnError:a},true)", 1,
            )
            register(modules, DISPLAY_MATH_ASSET, math_import + patched)
            for marker, replacement in MATH_SEARCH_PATCH:
                math_search = math_search.replace(marker, replacement, 1)
            search_import = b'import { restoreKaTeXForSearch } from "../chat-pane-navigator/conversation-math.js";\n'
            register(modules, MATH_SEARCH_ASSET, search_import + MATH_SEARCH_HELPERS + math_search)

        chart = recognized_module(CHAT_CHART_ASSET, CHAT_CHART_DIGEST)
        if chart.count(CHAT_CHART_ENTRY) == chart.count(CHAT_CHART_BOX_PROPS) == 1:
            entry_start = chart.index(CHAT_CHART_ENTRY)
            props_start = entry_start + len(b"function H(e){")
            props_end = chart.index(CHAT_CHART_BOX_PROPS, props_start) + len(b"}=i.c(e)")
            # The library's box props include constraints supplied by the widget.
            # Apply them to the placeholder so the transcript keeps its height.
            chart_import = b'import { createNearViewportChart } from "../chat-pane-navigator/chart-visibility.js";\n'
            wrapper = (
                b"function H(e){return M.jsx(cpnVisibleChart,e)}"
                b"const cpnVisibleChart=createNearViewportChart(l,({chartProps:e,pending})=>{"
                + chart[props_start:props_end]
                + b';return M.jsx(i.K,{as:"div",className:"Chart_Chart",'
                b"aspectRatio:eP??(eK||eT?void 0:4/3),height:eK,minHeight:eT,...eR,"
                b'children:M.jsx("div",{className:"Chart_ScrollViewport",ref:pending})})'
                b"},cpnNativeChart);"
            )
            native = CHAT_CHART_ENTRY.replace(b"function H(", b"function cpnNativeChart(", 1)
            register(modules, CHAT_CHART_ASSET, chart_import + chart.replace(CHAT_CHART_ENTRY, wrapper + native, 1))

        # Auto-width axes in the transcript can use geometry from the browser's
        # layout pass while keeping the native tick, label and margin calculation.
        axes = recognized_module(CHART_AXIS_ASSET, CHART_AXIS_DIGEST)
        if all(axes.count(marker) == 1 for marker, _ in CHART_AXIS_PATCH):
            for marker, replacement in CHART_AXIS_PATCH:
                axes = axes.replace(marker, replacement, 1)
            chart_axis_import = b'import { measureChartAxis } from "../chat-pane-navigator/chart-axis.js";\n'
            register(modules, CHART_AXIS_ASSET, chart_axis_import + axes)

        # The word-reveal observer can follow the existing lifetime of streaming
        # and its trailing animation. Completed replies can render without it.
        fluid = recognized_module(FLUID_ANIMATION_ASSET, FLUID_ANIMATION_DIGEST)
        if all(fluid.count(marker) == 1 for marker, _ in FLUID_ANIMATION_PATCH):
            for marker, replacement in FLUID_ANIMATION_PATCH:
                fluid = fluid.replace(marker, replacement, 1)
            register(modules, FLUID_ANIMATION_ASSET, fluid)

        # Build fresh detached SVG trees in one inert document per renderer.
        # The native tree builder and XML serialization remain in use.
        svg = recognized_module(DIL_SVG_ASSET, DIL_SVG_DIGEST)
        updated_svg = svg
        if all(updated_svg.count(marker) == 1 for marker, _ in DIL_SVG_PATCH):
            for marker, replacement in DIL_SVG_PATCH:
                updated_svg = updated_svg.replace(marker, replacement, 1)
            # Defer image work when the current box can reserve its size. The
            # near notification wakes the native React effect to do the draw.
            if all(updated_svg.count(marker) == 1 for marker, _ in SVG_VISIBILITY_PATCH):
                for marker, replacement in SVG_VISIBILITY_PATCH:
                    updated_svg = updated_svg.replace(marker, replacement, 1)
                viewport_import = b'import { watchNearConversation } from "../chat-pane-navigator/viewport-work.js";\n'
                updated_svg = viewport_import + updated_svg

        # The carousel edge fades can share one measurement across a frame.
        if updated_svg.count(DIL_CAROUSEL_WATCH) == 1:
            coalesced = DIL_CAROUSEL_WATCH.replace(
                b'},i=', b'};const stop=watchCarouselEdges(t,O,r);if(stop)return stop;let i=', 1,
            )
            carousel_import = b'import { watchCarouselEdges } from "../chat-pane-navigator/carousel-edges.js";\n'
            updated_svg = carousel_import + updated_svg.replace(DIL_CAROUSEL_WATCH, coalesced, 1)
        if updated_svg != svg:
            register(modules, DIL_SVG_ASSET, updated_svg)

        # Replies already observe the border box of embedded popover controls.
        # Wait for that first notification rather than flushing layout at mount.
        updated_popover = popover
        if popover.count(POPOVER_SIZE_READ) == 1:
            measured = (
                b"()=>{if(e){if(!e.closest(" + DIL_SIZE_SCOPE + b"))"
                b"n({width:e.offsetWidth,height:e.offsetHeight});let t=new ResizeObserver(t=>"
            )
            updated_popover = updated_popover.replace(POPOVER_SIZE_READ, measured, 1)

        # Radix sets the unpositioned menu's inline animation to none. Recording
        # that initial value avoids resolving styles during its ref callback.
        # Keep the live style declaration for the later animation transitions.
        if popover.count(MENU_PRESENCE_REF) == 1:
            updated_popover = updated_popover.replace(MENU_PRESENCE_REF, MENU_PRESENCE_INIT, 1)
        if shared_project:
            updated_popover = register_cli_quota_view(mark_released_topics(updated_popover, shared_project, b"s"))
        if scoped_home_mode:
            updated_popover = isolate_product_mode(updated_popover, PRESERVE_HOME_PREFERENCE)
        if updated_popover != popover:
            register(modules, POPOVER_SIZE_ASSET, updated_popover)

        # The desktop sidebar and transcript scroll inside the fixed app
        # shell. Its context menu still traps focus and intercepts outside
        # scrolling. It does not need to install a body scrollbar stylesheet.
        sidebar_menu = recognized_module(SIDEBAR_MENU_ASSET, SIDEBAR_MENU_DIGEST)
        updated_sidebar = sidebar_menu
        if all(sidebar_menu.count(marker) == 1 for marker, _ in SIDEBAR_MENU_PATCH):
            for marker, replacement in SIDEBAR_MENU_PATCH:
                updated_sidebar = updated_sidebar.replace(marker, replacement, 1)
        if shared_project:
            updated_sidebar = restore_quota_route(updated_sidebar)
        if updated_sidebar != sidebar_menu:
            register(modules, SIDEBAR_MENU_ASSET, updated_sidebar)

        responsive = recognized_module(DIL_RESPONSIVE_ASSET, DIL_RESPONSIVE_DIGEST)
        original_responsive = responsive
        # Pass the text attributes directly to JSX and keep the descendant
        # formatting context stable while its four boolean values are equal.
        if responsive.count(DIL_TEXT_PROPS) == responsive.count(DIL_TEXT_RENDER) == 1:
            props = DIL_TEXT_PROPS.replace(b"},k)", b"},k,ref,children)").replace(
                b"return{className:", b"return{ref,children,className:",
            )
            responsive = responsive.replace(DIL_TEXT_PROPS, props, 1).replace(
                DIL_TEXT_RENDER, DIL_TEXT_RENDER_PATCH, 1,
            )

        # Keep the native breakpoint calculation, reading the first width from
        # the observer callback where the browser has laid out the reply.
        if responsive.count(DIL_RESPONSIVE_INIT) == responsive.count(DIL_RESPONSIVE_OBSERVER) == 1:
            init = (
                b"[o,u]=(0,r.useState)(()=>l(i(e,{fallbackToWindow:n}))),"
                b"deferSize=!!(a&&e?.closest(" + DIL_SIZE_SCOPE + b')&&typeof ResizeObserver==="function");'
                b"return(0,r.useLayoutEffect)(()=>{if(!a||!e||deferSize)return;"
            )
            observer = (
                b'},[e,n,a,deferSize]),(0,r.useEffect)(()=>{if(!e||"u"<typeof ResizeObserver)return;'
                b"let read=()=>{let t=l(i(e,{fallbackToWindow:n}));u(e=>e.length===t.length&&e.every((e,n)=>e===t[n])?e:t)},"
                b"t=function(e){let t=null;function n(){t&&clearTimeout(t),t=window.setTimeout(()=>{e(),t=null},100)}"
                b"return n.cancel=()=>{t&&(clearTimeout(t),t=null)},n"
                b"}(read),first=deferSize;first||t();let r=new ResizeObserver(()=>{"
                b"if(first){first=false;read()}else t()});return r.observe(e),()=>{r.disconnect(),t.cancel()}},[e,n,deferSize]),o"
            )
            responsive = responsive.replace(DIL_RESPONSIVE_INIT, init, 1).replace(
                DIL_RESPONSIVE_OBSERVER, observer, 1,
            )
        if responsive != original_responsive:
            register(modules, DIL_RESPONSIVE_ASSET, responsive)

        # The zoom variable in a chat portal only positions its floating UI.
        # Wait for that UI to mount before reading the conversation's styles.
        portal = recognized_module(PORTAL_ZOOM_ASSET, PORTAL_ZOOM_DIGEST)
        if portal.count(PORTAL_ZOOM_EFFECT) == 1:
            zoom = PORTAL_ZOOM_EFFECT.replace(
                b"e();let t=new MutationObserver(e);",
                b"const release=watchPortalZoom(j,e);if(release)return release;e();let t=new MutationObserver(e);",
            )
            imported = b'import { watchPortalZoom } from "../chat-pane-navigator/portal-zoom.js";\n'
            register(modules, PORTAL_ZOOM_ASSET, imported + portal.replace(PORTAL_ZOOM_EFFECT, zoom, 1))

        # Clear the completed input immediately, then measure its reading anchor
        # after a paint opportunity if the scroller is still settled.
        reading = recognized_module(READING_ANCHOR_ASSET, READING_ANCHOR_DIGEST)
        if reading.count(READING_ANCHOR_UPDATE) == 1:
            update = (
                b"rA.current=null," + READING_ANCHOR_ALLOWED
                + b"&&scheduleReadingAnchor(rb,c.signal,()=>{" + READING_ANCHOR_ALLOWED + b"&&!d()&&r9()})"
            )
            imported = b'import { scheduleReadingAnchor } from "../chat-pane-navigator/reading-anchor.js";\n'
            register(modules, READING_ANCHOR_ASSET, imported + reading.replace(READING_ANCHOR_UPDATE, update, 1))

        # Tag only a completed, successful tool result on this verified build.
        # Approval reviews and error branches retain their native presentation.
        completed_output_asset = "835890.d10f7bbe37.js"
        completed_output = recognized_module(
            completed_output_asset, "43ffea61c424d6ac6e4993271aa8902b73dca12d68e9f4b4f944a6a6d504e1b2")
        completed_anchor = b"review:e},e.id)),t]})},lJ=lM?null:"
        if completed_output.count(completed_anchor) == 1:
            tagged = (
                b'review:e},e.id)),tY.completed&&tY.result?.type==="success"&&!tY.automaticApprovalReviews?.length?'
                b'(0,l.jsx)("div",{"data-cpn-successful-output":!0,children:t}):t]})},lJ=lM?null:'
            )
            register(modules, completed_output_asset, completed_output.replace(completed_anchor, tagged, 1))

        base = f"/assets/{RENDERER_DIR}"
        include = (
            ('<meta name="cpn-native-handoff" content="1">' if shared_project else '')
            + f'<link rel="stylesheet" href="{base}/chat-pane-navigator.css">'
            f'<script type="module" src="{base}/chat-pane-navigator.js"></script>'
        ).encode()
        for name in ("index.html", "detached-window.html"):
            if name not in web and name == "detached-window.html":
                continue
            page = read_entry(source, start, size, web.get(name))
            register(web, name, inject_html(page, include, name))
    else:
        raise ArchiveError(f"Unexpected archive: {archive}")

    write_header(destination, tree)
    source.seek(start)
    while size:
        blob = source.read(min(size, ASAR_BLOCK_SIZE))
        if not blob:
            raise ArchiveError("Truncated ASAR packed data")
        destination.write(blob)
        size -= len(blob)
    for blob in additions:
        destination.write(blob)


def private_status(path, entry_type, info=None):
    if info is None:
        info = path.lstat()
    if not entry_type(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
        raise ArchiveError(f"Expected a private cache entry owned by the current user: {path}")
    return info


def open_cache_lock(cache_root):
    descriptor = os.open(cache_root / "prepare.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    lock = os.fdopen(descriptor, "r")
    info = os.fstat(descriptor)
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid():
        lock.close()
        raise ArchiveError(f"Expected a user-owned cache lock in {cache_root}")
    if info.st_mode & 0o077:
        os.fchmod(descriptor, 0o600)
    return lock


@contextmanager
def cache_file(path):
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(descriptor, "rb") as stream:
        yield stream, private_status(path, stat.S_ISREG, os.fstat(descriptor))


def artifact_record(path):
    with cache_file(path) as (stream, info):
        if not info.st_size:
            raise ArchiveError(f"Empty cache artifact: {path}")
        digest = sha256()
        for block in iter(lambda: stream.read(ASAR_BLOCK_SIZE), b""):
            digest.update(block)
        if resource_identity(os.fstat(stream.fileno())) != resource_identity(info):
            raise ArchiveError(f"Cache artifact changed during verification: {path}")
    return {"size": info.st_size, "sha256": digest.hexdigest()}


def valid_cache(target):
    try:
        private_status(target, stat.S_ISDIR)
        runtime = target / "runtime"
        private_status(runtime, stat.S_ISDIR)
        if {file.name for file in runtime.iterdir()} != set(NATIVE_HELPERS):
            return False
        manifest_limit = 16 * 1024
        with cache_file(target / "manifest.json") as (stream, info):
            if info.st_size > manifest_limit:
                return False
            data = stream.read(manifest_limit + 1)
            if len(data) != info.st_size:
                return False
            manifest = json.loads(data)
        return isinstance(manifest, dict) and set(manifest) == set(CACHE_ARTIFACTS) and all(
            manifest[name] == artifact_record(target / name) for name in CACHE_ARTIFACTS
        )
    except (OSError, ValueError):
        return False


def mounted_cache_names(cache_root, proc=Path("/proc")):
    """Find cache names in mount roots and mount points, including older launches."""
    prefix = os.fsencode(cache_root) + b"/"
    names = set()
    readable = False
    try:
        processes = list(proc.iterdir())
    except OSError:
        return None
    for process in processes:
        if not process.name.isdecimal():
            continue
        try:
            lines = (process / "mountinfo").read_bytes().split(b"\n")
        except (FileNotFoundError, ProcessLookupError):
            continue
        except OSError:
            try:
                if process.stat().st_uid == os.geteuid():
                    return None
            except (FileNotFoundError, ProcessLookupError):
                pass
            except OSError:
                return None
            continue
        readable = True
        for line in lines:
            for field in line.split(b" ", 5)[3:5]:
                path = re.sub(rb"\\([0-3][0-7]{2})", lambda item: bytes([int(item[1], 8)]), field)
                if path.startswith(prefix):
                    names.add(os.fsdecode(path[len(prefix):].split(b"/", 1)[0]))
    return names if readable else None


@contextmanager
def idle_cache(path, mounted):
    if mounted is None or path.name in mounted:
        yield False
        return
    try:
        descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    except (FileNotFoundError, NotADirectoryError):
        yield True
        return
    try:
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            yield False
        else:
            yield True
    finally:
        os.close(descriptor)


def prune_cache(cache_root, target):
    builds, versions = [], []
    for path in cache_root.iterdir():
        if path == target:
            continue
        info = path.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid():
            continue
        if path.name.startswith(".build-"):
            builds.append(path)
        elif re.fullmatch(r"[0-9a-f]{64}", path.name):
            versions.append((info.st_mtime_ns, path))
    versions.sort(reverse=True)
    candidates = builds + [path for _, path in versions[CACHE_VERSIONS - 1:]]
    if not candidates:
        return
    mounted = mounted_cache_names(cache_root)
    for path in candidates:
        with idle_cache(path, mounted) as idle:
            if idle:
                shutil.rmtree(path)


def resource_identity(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def check_resources(system_resources, installed):
    if any(resource_identity((system_resources / archive).stat()) != info for archive, info in installed.items()):
        raise ArchiveError("ChatGPT resources changed during preparation")


def prepare(system_resources=SYSTEM_RESOURCES, cache_root=None, source_dir=SOURCE, *,
            account_switching=False, handoff_project=None):
    """Build both overlays in a temporary directory and publish them together."""
    if handoff_project and not account_switching:
        raise ArchiveError("共用会话需要独立账号启动入口。")
    if cache_root is None:
        xdg_cache = Path(os.environ.get("XDG_CACHE_HOME", ""))
        cache_root = (xdg_cache if xdg_cache.is_absolute() else Path.home() / ".cache") / RENDERER_DIR
    system_resources = Path(system_resources)
    cache_root = Path(cache_root)
    source_dir = Path(source_dir)
    asset_paths = [path for _, path in ELECTRON_ENTRIES]
    asset_paths.extend(f"renderer/{name}" for name in RENDERER_FILES)
    if account_switching:
        asset_paths.extend(path for _, path in ACCOUNT_ENTRIES)
    assets = {name: (source_dir / name).read_bytes() for name in asset_paths}
    if handoff_project:
        assets[HANDOFF_ENTRY[1]] = (source_dir / HANDOFF_ENTRY[1]).read_bytes()
        assets[QUOTA_ENTRY[1]] = (source_dir / QUOTA_ENTRY[1]).read_bytes()
        assets.update({name: (source_dir / name).read_bytes() for _, name in EDIT_ENTRIES})
        project = Path(handoff_project).resolve(strict=True)
        if not project.is_dir():
            raise ArchiveError("共用会话工作区必须是目录。")
        assets["handoff-project"] = json.dumps(str(project)).encode()
    helpers = {name: (source_dir / name).read_bytes() for name in NATIVE_HELPERS}
    version = sha256(Path(__file__).read_bytes())
    for name, data in sorted((assets | helpers).items()):
        version.update(name.encode())
        version.update(sha256(data).digest())

    cache_root = cache_root.parent.resolve() / cache_root.name
    try:
        cache_root.mkdir(mode=0o700, parents=True)
    except FileExistsError:
        pass
    if stat.S_IMODE(private_status(cache_root, stat.S_ISDIR).st_mode) != 0o700:
        raise ArchiveError(f"Expected a 0700 cache directory: {cache_root}")
    with open_cache_lock(cache_root) as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        installed = {archive: resource_identity((system_resources / archive).stat()) for archive in ARCHIVES}
        for info in installed.values():
            version.update(str(info).encode())
        target = cache_root / version.hexdigest()
        prune_cache(cache_root, target)
        if valid_cache(target):
            check_resources(system_resources, installed)
            return target
        account_changes = account_patches(system_resources, handoff=bool(handoff_project)) if account_switching else {}
        if handoff_project and not account_changes:
            raise ArchiveError("当前客户端版本无法接入原会话。")
        if account_switching and not account_changes:
            print("Chat Pane Navigator: 此客户端版本暂未适配账号切换。", file=sys.stderr)
        with tempfile.TemporaryDirectory(dir=cache_root, prefix=".build-") as temp:
            staging = Path(temp) / "resources"
            staging.mkdir(mode=0o700)
            for archive in ARCHIVES:
                output = staging / archive
                with (system_resources / archive).open("rb") as source, output.open("wb") as dest:
                    if resource_identity(os.fstat(source.fileno())) != installed[archive]:
                        raise ArchiveError("ChatGPT resources changed during preparation")
                    build(source, dest, archive, assets, account_changes.get(archive))
                    dest.flush()
                    os.fchmod(dest.fileno(), 0o600)
                    os.fsync(dest.fileno())
            # A running Electron process must use the helper that understands
            # its renderer's viewport contract, even after the checkout changes.
            runtime = staging / "runtime"
            runtime.mkdir(mode=0o700)
            for name, data in helpers.items():
                helper = runtime / name
                helper.write_bytes(data)
                helper.chmod(0o600)
            manifest = {name: artifact_record(staging / name) for name in CACHE_ARTIFACTS}
            manifest_path = staging / "manifest.json"
            manifest_path.write_text(json.dumps(manifest, sort_keys=True) + "\n", encoding="utf-8")
            manifest_path.chmod(0o600)
            check_resources(system_resources, installed)
            if target.exists() or target.is_symlink():
                with idle_cache(target, mounted_cache_names(cache_root)) as idle:
                    if not idle:
                        raise ArchiveError(f"Cannot rebuild a cache directory while it may be mounted: {target}")
                    target.rename(Path(temp) / "incomplete")
                    staging.rename(target)
            else:
                staging.rename(target)
    return target


def main():
    try:
        project = (os.environ.get("CHAT_PANE_NAVIGATOR_CLI_PROJECT")
                   if os.environ.get("CHAT_PANE_NAVIGATOR_CLI_HANDOFF_HOME") else None)
        print(prepare(account_switching=bool(os.environ.get("CHAT_PANE_NAVIGATOR_ACCOUNT_ROOT")),
                      handoff_project=project))
    except (OSError, KeyError, TypeError, ValueError) as error:
        print(f"Chat Pane Navigator: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
