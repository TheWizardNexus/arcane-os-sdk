/* Load as a classic script after the app-id declaration and before styles.
 * This presentation cache never opens the profile or its storage lifecycle.
 * ThemeManager imports the same owner when no early script was requested.
 */
(function installArcaneThemePresentation(){
    if(globalThis.arcaneThemePresentation) return;

    const classesKey=Symbol.for('arcane.user-skin.classes');
    const pendingKey=Symbol.for('arcane.user-skin.pending-body');
    const restoredProperties=new WeakMap();

    function reportError(message,error){
        globalThis.console?.warn(message,error);
    }

    function cacheRecord(root){
        if(!root) return null;
        const documentObject=root.ownerDocument||globalThis.document;
        const metaId=documentObject?.querySelector?.('meta[name="arcane-app-id"]')?.getAttribute('content');
        const rootId=documentObject?.documentElement?.dataset.arcaneAppId;
        if(metaId&&rootId&&metaId!==rootId){
            throw new Error('The document contains conflicting Arcane application identities.');
        }
        const applicationId=metaId||rootId;
        if(!applicationId) return null;
        const storage=globalThis.localStorage;
        if(!storage) return null;
        const key=`arcane.apps.${applicationId}:arcane.theme.presentation`;
        const raw=storage.getItem(key);
        let value={};
        if(raw!==null){
            try{
                value=JSON.parse(raw);
            }catch(error){
                api.reportError('[Arcane theme] Unable to read the previous presentation.',error);
            }
        }
        return {storage,key,value};
    }

    function remember(fields,root=globalThis.document?.documentElement){
        try{
            const cached=cacheRecord(root);
            if(!cached) return false;
            cached.storage.setItem(cached.key,JSON.stringify({
                skin:cached.value?.skin,
                palette:cached.value?.palette,
                appearance:cached.value?.appearance,
                customProperties:cached.value?.customProperties,
                ...fields
            }));
            return true;
        }catch(error){
            api.reportError('[Arcane theme] Unable to cache the current presentation.',error);
            return false;
        }
    }

    function applyUserSkin(skin,{
        root=globalThis.document?.documentElement,
        body=(root?.ownerDocument||globalThis.document)?.body,
        cache=true
    }={}){
        if(!skin||!root) return null;
        const nextClasses=new Set(String(skin).match(/[^\t\n\f\r ]+/gu)||[]);
        const documentObject=root.ownerDocument||globalThis.document;
        if(body){
            const pending=root[pendingKey];
            if(pending){
                documentObject?.removeEventListener('DOMContentLoaded',pending.apply);
                delete root[pendingKey];
            }
            const owned=body[classesKey]||(body[classesKey]=new Set());
            for(const name of owned){
                if(!nextClasses.has(name)){
                    body.classList.remove(name);
                    owned.delete(name);
                }
            }
            for(const name of nextClasses){
                if(!body.classList.contains(name)){
                    body.classList.add(name);
                    owned.add(name);
                }
            }
        }else if(documentObject?.addEventListener){
            if(!root[pendingKey]){
                const pending={skin,apply:null};
                pending.apply=function applySkinWhenBodyExists(){
                    applyUserSkin(pending.skin,{root,cache:false});
                };
                root[pendingKey]=pending;
                documentObject.addEventListener('DOMContentLoaded',pending.apply,{once:true});
            }
            root[pendingKey].skin=skin;
        }
        // Retain stylesheet precedence while preserving every supplied class.
        let palette='default';
        for(const name of ['warm','curious','hopeful','harmony','warrior']){
            if(nextClasses.has(name)) palette=name;
        }
        root.dataset.userSkin=palette;
        if(cache) remember({skin:typeof skin==='number'?String(skin):skin,palette},root);
        return palette;
    }

    const REGISTERED_COLOR_PROPERTIES=[
        ['--background','rgb(244, 246, 251)'],
        ['--modal-background','rgb(255, 255, 255)'],
        ['--text-color','rgb(23, 34, 56)'],
        ['--primary-color','rgb(23, 34, 56)'],
        ['--secondary-color','rgb(229, 233, 243)'],
        ['--accent-color','rgb(118, 87, 213)'],
        ['--button-text-color','rgb(255, 255, 255)'],
        ['--border-color','rgb(203, 211, 226)'],
        ['--focus-color','rgb(118, 87, 213)'],
        ['--muted-text-color','rgb(95, 107, 130)'],
        ['--shadow-color','rgba(23, 34, 56, 0.16)'],
        ['--platinum','rgb(102, 112, 133)'],
        ['--chat-user-bubble-bg','rgb(23, 34, 56)'],
        ['--chat-user-bubble-text','rgb(255, 255, 255)'],
        ['--chat-user-bubble-border','rgb(23, 34, 56)'],
        ['--chat-user-name-color','rgb(255, 255, 255)'],
        ['--chat-user-time-color','rgb(255, 255, 255)'],
        ['--chat-ai-bubble-bg','rgb(244, 246, 251)'],
        ['--chat-ai-bubble-text','rgb(23, 34, 56)'],
        ['--chat-ai-bubble-border','rgb(203, 211, 226)'],
        ['--chat-ai-name-color','rgb(23, 34, 56)'],
        ['--chat-ai-time-color','rgb(95, 107, 130)']
    ];

    function registerThemeColorProperties(){
        const register=globalThis.CSS?.registerProperty;
        if(typeof register!=='function') return;
        for(const [name,initialValue] of REGISTERED_COLOR_PROPERTIES){
            try{
                register.call(globalThis.CSS,{name,syntax:'<color>',inherits:true,initialValue});
            }catch{}
        }
    }

    function restore(root=globalThis.document?.documentElement){
        try{
            const saved=cacheRecord(root)?.value;
            if(!saved) return null;
            if(saved.appearance){
                for(const name of ['colorScheme','density','reduceMotion']){
                    const value=saved.appearance[name];
                    if(value===null||value===undefined) delete root.dataset[name];
                    else root.dataset[name]=value;
                }
                if(saved.appearance.baseColorScheme){
                    root.style.colorScheme=saved.appearance.baseColorScheme;
                }else{
                    root.style.colorScheme='';
                }
                root.style.fontSize=saved.appearance.fontSize||'';
                for(const property of restoredProperties.get(root)||[]){
                    root.style.removeProperty(property);
                }
                const properties=Object.entries(saved.customProperties||{});
                for(const [property,value] of properties) root.style.setProperty(property,value);
                restoredProperties.set(root,properties.map(([property])=>property));
                if(saved.customProperties) root.dataset.arcaneSkin=saved.arcaneSkin||'custom';
                else delete root.dataset.arcaneSkin;
            }
            applyUserSkin(saved.skin,{root,cache:false});
            if(root?.dataset){
                if('arcaneFouc' in root.dataset) delete root.dataset.arcaneFouc;
                if(root.dataset.arcaneReveal==='pending') root.dataset.arcaneReveal='ready';
            }
            return saved;
        }catch(error){
            api.reportError('[Arcane theme] Unable to restore the previous presentation.',error);
            return null;
        }
    }

    registerThemeColorProperties();
    const api={applyUserSkin,remember,restore,reportError};
    globalThis.arcaneThemePresentation=api;
    restore();
})();
