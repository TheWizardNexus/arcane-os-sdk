import Is from 'strong-type';
const is=new Is(false);

import Theme,{arcaneDarkThemeTokens,arcaneLightThemeTokens,themeTokens} from '../entities/Theme.js';
import PreferenceStore from './PreferenceStore.js';
import {applyAppearancePreferences,createAppearancePreferenceStore} from './AppearancePreferences.js';
import SystemAppearance from './SystemAppearance.js';
import './ThemePresentation.js';
import {arcaneLogging} from 'arcane-os/logging';
import {
    createArcaneEventSource,
    projectArcaneDOMEvent
} from 'arcane-os/event-manager';

const skinSchema=[
    {key:'appearance.activeSkin',type:'text',defaultValue:''},
    {key:'appearance.customSkin',type:'text',defaultValue:''}
];

const presentation=globalThis.arcaneThemePresentation;
presentation.reportError=function reportThemePresentationError(message,error){
    arcaneLogging.warn(message,error);
};

const SCHEME_PREFIX='scheme:';
const BUILTIN_SCHEMES=new Set(['system','light','dark','custom']);
const sharedColorSchemes=new Map();
const instanceColorSchemes=new WeakMap();

function normalizeSchemeId(id){
    if(!is.string(id)) throw new TypeError('Color scheme id must be a non-empty string.');
    const normalized=id.trim();
    if(!normalized) throw new TypeError('Color scheme id must be a non-empty string.');
    if(BUILTIN_SCHEMES.has(normalized)){
        throw new RangeError(`"${normalized}" is a built-in color scheme and cannot be overwritten.`);
    }
    return normalized;
}

function readSchemeToken(source,...candidates){
    for(const key of candidates){
        if(Object.prototype.hasOwnProperty.call(source,key)){
            const value=source[key];
            if(value!==undefined&&value!==null&&String(value).trim()!=='') return value;
        }
    }
    return undefined;
}

function inferBaseScheme(definition,rawTokens){
    const explicit=definition?.scheme??definition?.baseScheme??definition?.colorScheme;
    if(explicit==='dark'||explicit==='light') return explicit;
    const background=readSchemeToken(rawTokens,'background','--background');
    if(background!==undefined&&typeof Theme.relativeLuminance==='function'){
        try{
            return Theme.relativeLuminance(background)<0.25?'dark':'light';
        }catch{}
    }
    return 'light';
}

function normalizeSchemeDefinition(id,definition={}){
    const schemeId=normalizeSchemeId(id);
    if(!is.object(definition)||is.array(definition)){
        throw new TypeError('Color scheme definition must be an object.');
    }
    const rawTokens={
        ...definition,
        ...(is.object(definition.tokens)&&!is.array(definition.tokens)?definition.tokens:{}),
        ...(is.object(definition.extendedTokens)&&!is.array(definition.extendedTokens)?definition.extendedTokens:{})
    };
    const baseScheme=inferBaseScheme(definition,rawTokens);
    const defaults=baseScheme==='dark'?arcaneDarkThemeTokens:arcaneLightThemeTokens;
    const ensureContrast=definition.ensureContrast!==false;
    const contrastHelper=typeof Theme.ensureReadableColor==='function'?Theme.ensureReadableColor:null;

    const background=readSchemeToken(rawTokens,'background','--background')??defaults.background;
    const surface=readSchemeToken(rawTokens,'surface','modalBackground','--modal-background')??defaults.surface;
    const primary=readSchemeToken(rawTokens,'primary','primaryColor','--primary-color')??defaults.primary;
    const secondary=readSchemeToken(rawTokens,'secondary','secondaryColor','--secondary-color')??defaults.secondary;
    const focus=readSchemeToken(rawTokens,'focus','focusColor','--focus-color','accent','accentColor','--accent-color')??defaults.focus;
    const accent=readSchemeToken(rawTokens,'accent','accentColor','--accent-color')??focus;
    const border=readSchemeToken(rawTokens,'border','borderColor','--border-color')??defaults.border;

    let text=readSchemeToken(rawTokens,'text','textColor','--text-color')??defaults.text;
    let buttonText=readSchemeToken(rawTokens,'buttonText','buttonTextColor','--button-text-color')??defaults.buttonText;
    let mutedText=readSchemeToken(rawTokens,'mutedText','mutedTextColor','--muted-text-color')
        ??(baseScheme==='dark'?'rgb(174, 184, 204)':'rgb(95, 107, 130)');

    const chatUserBubbleBg=readSchemeToken(rawTokens,'chatUserBubbleBg','--chat-user-bubble-bg')??primary;
    const chatUserBubbleBorder=readSchemeToken(rawTokens,'chatUserBubbleBorder','--chat-user-bubble-border')??chatUserBubbleBg;
    let chatUserBubbleText=readSchemeToken(rawTokens,'chatUserBubbleText','--chat-user-bubble-text')??buttonText;
    let chatUserNameColor=readSchemeToken(rawTokens,'chatUserNameColor','--chat-user-name-color')??chatUserBubbleText;
    let chatUserTimeColor=readSchemeToken(rawTokens,'chatUserTimeColor','--chat-user-time-color')??chatUserBubbleText;

    const chatAiBubbleBg=readSchemeToken(rawTokens,'chatAiBubbleBg','--chat-ai-bubble-bg')??background;
    const chatAiBubbleBorder=readSchemeToken(rawTokens,'chatAiBubbleBorder','--chat-ai-bubble-border')??border;
    let chatAiBubbleText=readSchemeToken(rawTokens,'chatAiBubbleText','--chat-ai-bubble-text')??text;
    let chatAiNameColor=readSchemeToken(rawTokens,'chatAiNameColor','--chat-ai-name-color')??chatAiBubbleText;
    let chatAiTimeColor=readSchemeToken(rawTokens,'chatAiTimeColor','--chat-ai-time-color')??mutedText;

    if(ensureContrast&&contrastHelper){
        text=contrastHelper(text,background,{minRatio:4.5});
        buttonText=contrastHelper(buttonText,primary,{minRatio:4.5});
        mutedText=contrastHelper(mutedText,background,{minRatio:4.5});
        chatUserBubbleText=contrastHelper(chatUserBubbleText,chatUserBubbleBg,{minRatio:4.5});
        chatUserNameColor=contrastHelper(chatUserNameColor,chatUserBubbleBg,{minRatio:4.5});
        chatUserTimeColor=contrastHelper(chatUserTimeColor,chatUserBubbleBg,{minRatio:4.5});
        chatAiBubbleText=contrastHelper(chatAiBubbleText,chatAiBubbleBg,{minRatio:4.5});
        chatAiNameColor=contrastHelper(chatAiNameColor,chatAiBubbleBg,{minRatio:4.5});
        chatAiTimeColor=contrastHelper(chatAiTimeColor,chatAiBubbleBg,{minRatio:4.5});
    }

    const themeInput={
        name:String(definition.label||definition.name||schemeId).slice(0,40),
        scheme:baseScheme,
        ensureContrast,
        tokens:{
            background,
            surface,
            text,
            primary,
            secondary,
            buttonText,
            border,
            focus,
            accent,
            mutedText,
            shadow:readSchemeToken(rawTokens,'shadow','shadowColor','--shadow-color'),
            platinum:readSchemeToken(rawTokens,'platinum','--platinum'),
            chatUserBubbleBg,
            chatUserBubbleText,
            chatUserBubbleBorder,
            chatUserNameColor,
            chatUserTimeColor,
            chatAiBubbleBg,
            chatAiBubbleText,
            chatAiBubbleBorder,
            chatAiNameColor,
            chatAiTimeColor
        }
    };
    const theme=new Theme(themeInput);
    const label=String(definition.label||definition.name||schemeId).trim()||schemeId;
    return Object.freeze({
        id:schemeId,
        label,
        scheme:baseScheme,
        theme,
        ensureContrast
    });
}

function getInstanceSchemeMap(manager){
    let map=instanceColorSchemes.get(manager);
    if(!map){
        map=new Map();
        instanceColorSchemes.set(manager,map);
    }
    return map;
}

function resolveColorScheme(id,manager=null){
    if(!is.string(id)) return null;
    const normalized=id.trim();
    if(!normalized) return null;
    if(manager){
        const local=instanceColorSchemes.get(manager)?.get(normalized);
        if(local) return local;
    }
    return sharedColorSchemes.get(normalized)||null;
}

function snapshotCustomProperties(root,theme){
    const properties=themeTokens.map(({property})=>property);
    if(theme?.extendedTokens&&Array.isArray(Theme.extendedTokens)){
        for(const token of Theme.extendedTokens){
            if(Object.prototype.hasOwnProperty.call(theme.extendedTokens,token.key)){
                properties.push(token.property);
            }
        }
    }
    return Object.fromEntries(properties.map(property=>[
        property,
        root.style.getPropertyValue(property)
    ]));
}

export function ensureReadableColor(foreground,background,options={}){
    return Theme.ensureReadableColor(foreground,background,options);
}

export function registerColorScheme(id,definition={}){
    const record=normalizeSchemeDefinition(id,definition);
    sharedColorSchemes.set(record.id,record);
    return {id:record.id,label:record.label,scheme:record.scheme,theme:record.theme.toJSON()};
}

export function registerColorSchemes(schemes={}){
    if(!is.object(schemes)||is.array(schemes)){
        throw new TypeError('Color schemes registry must be a keyed object or map.');
    }
    const entries=schemes instanceof Map?[...schemes.entries()]:Object.entries(schemes);
    return entries.map(([id,definition])=>registerColorScheme(id,definition));
}

export function unregisterColorScheme(id){
    if(!is.string(id)) return false;
    return sharedColorSchemes.delete(id.trim());
}

export function getColorSchemes(){
    return [...sharedColorSchemes.values()].map(record=>({
        id:record.id,
        label:record.label,
        scheme:record.scheme,
        theme:record.theme.toJSON()
    }));
}

export function applyUserSkin(skin,options){
    return presentation.applyUserSkin(skin,options);
}

export default class ThemeManager{
    #events;
    #operationSequence=0;

    constructor({appearanceStore=null,skinStore=null,systemAppearance=null,root=null,schemes=null}={}){
        this.appearanceStore=appearanceStore||createAppearancePreferenceStore();
        this.skinStore=skinStore||new PreferenceStore({namespace:'arcane',schema:skinSchema});
        this.root=root||globalThis.document?.documentElement||null;
        this.systemAppearance=systemAppearance||new SystemAppearance();
        this.appearance=this.appearanceStore.defaults();
        this.skinState=this.skinStore.defaults();
        this.customTheme=null;
        if(schemes) this.registerColorSchemes(schemes);
        this.#events=createArcaneEventSource(this,{
            source:'theme-manager',
            eventTypes:['arcane-theme-change']
        });
    }

    static ensureReadableColor(foreground,background,options={}){
        return ensureReadableColor(foreground,background,options);
    }

    static registerColorScheme(id,definition={}){
        return registerColorScheme(id,definition);
    }

    static registerColorSchemes(schemes={}){
        return registerColorSchemes(schemes);
    }

    static unregisterColorScheme(id){
        return unregisterColorScheme(id);
    }

    static getColorSchemes(){
        return getColorSchemes();
    }

    registerColorScheme(id,definition={}){
        const record=normalizeSchemeDefinition(id,definition);
        getInstanceSchemeMap(this).set(record.id,record);
        return {id:record.id,label:record.label,scheme:record.scheme,theme:record.theme.toJSON()};
    }

    registerColorSchemes(schemes={}){
        if(!is.object(schemes)||is.array(schemes)){
            throw new TypeError('Color schemes registry must be a keyed object or map.');
        }
        const entries=schemes instanceof Map?[...schemes.entries()]:Object.entries(schemes);
        return entries.map(([id,definition])=>this.registerColorScheme(id,definition));
    }

    unregisterColorScheme(id){
        if(!is.string(id)) return false;
        const normalized=id.trim();
        const deletedLocal=getInstanceSchemeMap(this).delete(normalized);
        const deletedShared=sharedColorSchemes.delete(normalized);
        return deletedLocal||deletedShared;
    }

    getColorSchemes(){
        const combined=new Map(sharedColorSchemes);
        for(const [id,record] of getInstanceSchemeMap(this)) combined.set(id,record);
        return [...combined.values()].map(record=>({
            id:record.id,
            label:record.label,
            scheme:record.scheme,
            theme:record.theme.toJSON()
        }));
    }

    async load(){
        const [appearance,skinState]=await Promise.all([this.appearanceStore.load(),this.skinStore.load()]);
        this.appearance=appearance;
        this.skinState=skinState;
        this.customTheme=parseTheme(skinState['appearance.customSkin']);
        this.apply();
        return this.current();
    }

    apply(){
        if(!this.root) return this.current();
        const hadCustomScheme=Boolean(this.root.dataset?.arcaneScheme);
        Theme.clear(this.root);
        if(this.root.dataset&&'arcaneScheme' in this.root.dataset) delete this.root.dataset.arcaneScheme;
        if(hadCustomScheme||(this.root.style&&this.root.style.colorScheme)) this.root.style.colorScheme='';
        applyAppearancePreferences(this.appearance,this.root);

        const activeSkin=this.skinState['appearance.activeSkin'];
        const activeScheme=is.string(activeSkin)&&activeSkin.startsWith(SCHEME_PREFIX)
            ?resolveColorScheme(activeSkin.slice(SCHEME_PREFIX.length),this)
            :null;

        let appliedTheme=null;
        let appliedArcaneSkin=null;
        let baseColorScheme=null;

        if(activeSkin==='custom'&&this.customTheme){
            this.customTheme.apply(this.root);
            appliedTheme=this.customTheme;
            appliedArcaneSkin='custom';
        }else if(activeScheme){
            activeScheme.theme.apply(this.root);
            this.root.dataset.arcaneSkin='scheme';
            this.root.dataset.arcaneScheme=activeScheme.id;
            this.root.dataset.colorScheme=activeScheme.id;
            if(this.root.style) this.root.style.colorScheme=activeScheme.scheme;
            appliedTheme=activeScheme.theme;
            appliedArcaneSkin='scheme';
            baseColorScheme=activeScheme.scheme;
        }

        presentation.remember({
            arcaneSkin:appliedArcaneSkin,
            appearance:{
                colorScheme:this.root.dataset.colorScheme||null,
                baseColorScheme,
                density:this.root.dataset.density||null,
                reduceMotion:this.root.dataset.reduceMotion||null,
                fontSize:this.root.style.fontSize||''
            },
            customProperties:appliedTheme
                ?snapshotCustomProperties(this.root,appliedTheme)
                :null
        },this.root);
        if(this.root.dataset){
            if('arcaneFouc' in this.root.dataset) delete this.root.dataset.arcaneFouc;
            if(this.root.dataset.arcaneReveal==='pending') this.root.dataset.arcaneReveal='ready';
        }
        return this.current();
    }

    current(){
        const activeSkin=this.skinState['appearance.activeSkin'];
        if(activeSkin==='custom'&&this.customTheme){
            return {
                mode:'custom',
                appearance:{...this.appearance},
                theme:this.customTheme?.toJSON()||null
            };
        }
        if(is.string(activeSkin)&&activeSkin.startsWith(SCHEME_PREFIX)){
            const scheme=resolveColorScheme(activeSkin.slice(SCHEME_PREFIX.length),this);
            if(scheme){
                return {
                    mode:scheme.id,
                    scheme:scheme.scheme,
                    label:scheme.label,
                    appearance:{...this.appearance},
                    theme:scheme.theme.toJSON()
                };
            }
        }
        return {
            mode:this.appearance['appearance.colorScheme']||'system',
            appearance:{...this.appearance},
            theme:null
        };
    }

    async setScheme(scheme='system'){
        const requested=is.string(scheme)?scheme.trim():'';
        const customScheme=requested&&!BUILTIN_SCHEMES.has(requested)
            ?resolveColorScheme(requested,this)
            :null;
        if(customScheme){
            await Promise.all([
                this.appearanceStore.set('appearance.colorScheme',customScheme.scheme),
                this.skinStore.set('appearance.activeSkin',`${SCHEME_PREFIX}${customScheme.id}`)
            ]);
            this.appearance={...this.appearance,'appearance.colorScheme':customScheme.scheme};
            this.skinState={...this.skinState,'appearance.activeSkin':`${SCHEME_PREFIX}${customScheme.id}`};
            this.apply();await this.syncSystemAppearance();this.emit('color-scheme-changed');
            return this.current();
        }
        const normalized=['system','light','dark'].includes(scheme)?scheme:'system';
        await Promise.all([
            this.appearanceStore.set('appearance.colorScheme',normalized),
            this.skinStore.set('appearance.activeSkin','')
        ]);
        this.appearance={...this.appearance,'appearance.colorScheme':normalized};
        this.skinState={...this.skinState,'appearance.activeSkin':''};
        this.apply();await this.syncSystemAppearance();this.emit('color-scheme-changed');
        return this.current();
    }

    async saveCustom(input={}){
        const theme=Theme.fromJSON(input);
        await Promise.all([
            this.skinStore.set('appearance.customSkin',JSON.stringify(theme)),
            this.skinStore.set('appearance.activeSkin','custom'),
            this.appearanceStore.set('appearance.colorScheme',theme.scheme)
        ]);
        this.customTheme=theme;
        this.skinState={...this.skinState,'appearance.customSkin':JSON.stringify(theme),'appearance.activeSkin':'custom'};
        this.appearance={...this.appearance,'appearance.colorScheme':theme.scheme};
        this.apply();await this.syncSystemAppearance();this.emit('custom-theme-activated');
        return this.current();
    }

    async activateCustom(){
        if(!this.customTheme) await this.load();
        if(!this.customTheme) return this.current();
        await Promise.all([
            this.skinStore.set('appearance.activeSkin','custom'),
            this.appearanceStore.set('appearance.colorScheme',this.customTheme.scheme)
        ]);
        this.skinState={...this.skinState,'appearance.activeSkin':'custom'};
        this.appearance={...this.appearance,'appearance.colorScheme':this.customTheme.scheme};
        this.apply();await this.syncSystemAppearance();this.emit('custom-theme-activated');
        return this.current();
    }

    preview(input={}){
        const theme=Theme.fromJSON(input);
        if(this.root) theme.apply(this.root);
        return theme;
    }

    async resetCustom(){
        await Promise.all([
            this.skinStore.set('appearance.customSkin',''),
            this.skinStore.set('appearance.activeSkin','')
        ]);
        this.customTheme=null;
        this.skinState={...this.skinState,'appearance.customSkin':'','appearance.activeSkin':''};
        this.apply();await this.syncSystemAppearance();this.emit('custom-theme-reset');
        return this.current();
    }

    async syncSystemAppearance(){
        const state=this.current();
        const activeSkin=this.skinState['appearance.activeSkin'];
        const schemeRecord=state.mode!=='custom'&&is.string(activeSkin)&&activeSkin.startsWith(SCHEME_PREFIX)
            ?resolveColorScheme(activeSkin.slice(SCHEME_PREFIX.length),this)
            :null;
        const theme=state.mode==='custom'
            ?this.customTheme
            :schemeRecord?.theme||null;
        const tokens=theme?.tokens||(state.mode==='dark'?arcaneDarkThemeTokens:state.mode==='light'?arcaneLightThemeTokens:null);
        return this.systemAppearance.apply({
            scheme:theme?.scheme||state.scheme||state.mode,
            captionColor:tokens?.surface||null,
            textColor:tokens?.text||null
        });
    }

    emit(reason='theme-state-applied'){
        const state=this.current();
        const detail={...state,reason};
        this.#operationSequence+=1;
        const {occurrence}=this.#events.dispatch(
            'arcane-theme-change',
            detail,
            {
                operationId:`theme-manager-${this.#events.instanceId}-${this.#operationSequence}`,
                publicDetail:{mode:detail.mode,reason}
            }
        );
        if(is.function(globalThis.CustomEvent)
            &&is.function(globalThis.dispatchEvent)){
            projectArcaneDOMEvent(globalThis,occurrence);
        }
        return occurrence;
    }

    dispose(){
        return this.#events.dispose();
    }

    destroy(){
        return this.dispose();
    }
}

function parseTheme(value){
    if(!value) return null;
    try{return Theme.fromJSON(value);}catch{return null;}
}

export async function loadAndApplyTheme(options={}){
    const manager=options.manager||new ThemeManager(options);
    if(options.schemes) manager.registerColorSchemes(options.schemes);
    // Synchronous presentation only: authoritative preferences still load in
    // parallel below and never wait for the profile or page rendering.
    presentation.restore(manager.root);
    try{
        if(globalThis.user?.ready) applyUserSkin(globalThis.user.skin,{root:manager.root});
    }catch(error){
        arcaneLogging.warn('[Arcane theme] Unable to apply the saved user skin.',error);
    }
    const state=await manager.load();
    return {manager,state};
}
