import Is from 'strong-type';
const is=new Is(false);

const HEX_COLOR=/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_COLOR=/^(rgb|rgba)\(\s*(\d{1,3}(?:\.\d+)?)(?:\s*,\s*|\s+)(\d{1,3}(?:\.\d+)?)(?:\s*,\s*|\s+)(\d{1,3}(?:\.\d+)?)(?:\s*(?:,|\/)\s*(0|1|0?\.\d+|\d+(?:\.\d+)?%))?\s*\)$/i;
const NAMED_COLORS=Object.freeze({
    black:{red:0,green:0,blue:0,alpha:1},
    white:{red:255,green:255,blue:255,alpha:1},
    transparent:{red:0,green:0,blue:0,alpha:0}
});

export const arcaneLightThemeTokens=Object.freeze({
    background:'rgb(244, 246, 251)',
    surface:'rgb(255, 255, 255)',
    text:'rgb(23, 34, 56)',
    primary:'rgb(23, 34, 56)',
    secondary:'rgb(229, 233, 243)',
    buttonText:'rgb(255, 255, 255)',
    border:'rgb(203, 211, 226)',
    focus:'rgb(118, 87, 213)'
});

export const arcaneDarkThemeTokens=Object.freeze({
    background:'rgb(13, 18, 32)',
    surface:'rgb(21, 28, 45)',
    text:'rgb(237, 241, 250)',
    primary:'rgb(36, 43, 66)',
    secondary:'rgb(26, 33, 52)',
    buttonText:'rgb(255, 255, 255)',
    border:'rgb(59, 69, 94)',
    focus:'rgb(171, 148, 255)'
});

export const themeTokens=Object.freeze([
    Object.freeze({key:'background',property:'--background',label:'Page background',defaultValue:arcaneLightThemeTokens.background}),
    Object.freeze({key:'surface',property:'--modal-background',label:'Raised surfaces',defaultValue:arcaneLightThemeTokens.surface}),
    Object.freeze({key:'text',property:'--text-color',label:'Text',defaultValue:arcaneLightThemeTokens.text}),
    Object.freeze({key:'primary',property:'--primary-color',label:'Primary',defaultValue:arcaneLightThemeTokens.primary}),
    Object.freeze({key:'secondary',property:'--secondary-color',label:'Secondary',defaultValue:arcaneLightThemeTokens.secondary}),
    Object.freeze({key:'buttonText',property:'--button-text-color',label:'Text on primary',defaultValue:arcaneLightThemeTokens.buttonText}),
    Object.freeze({key:'border',property:'--border-color',label:'Borders',defaultValue:arcaneLightThemeTokens.border}),
    Object.freeze({key:'focus',property:'--focus-color',label:'Focus and accent',defaultValue:arcaneLightThemeTokens.focus})
]);

const extendedTokenDefinitions=Object.freeze([
    Object.freeze({key:'accent',aliases:['accentColor','--accent-color'],property:'--accent-color'}),
    Object.freeze({key:'mutedText',aliases:['mutedTextColor','--muted-text-color'],property:'--muted-text-color'}),
    Object.freeze({key:'shadow',aliases:['shadowColor','--shadow-color'],property:'--shadow-color'}),
    Object.freeze({key:'platinum',aliases:['--platinum'],property:'--platinum'}),
    Object.freeze({key:'chatUserBubbleBg',aliases:['--chat-user-bubble-bg'],property:'--chat-user-bubble-bg'}),
    Object.freeze({key:'chatUserBubbleText',aliases:['--chat-user-bubble-text'],property:'--chat-user-bubble-text'}),
    Object.freeze({key:'chatUserBubbleBorder',aliases:['--chat-user-bubble-border'],property:'--chat-user-bubble-border'}),
    Object.freeze({key:'chatUserNameColor',aliases:['--chat-user-name-color'],property:'--chat-user-name-color'}),
    Object.freeze({key:'chatUserTimeColor',aliases:['--chat-user-time-color'],property:'--chat-user-time-color'}),
    Object.freeze({key:'chatAiBubbleBg',aliases:['--chat-ai-bubble-bg'],property:'--chat-ai-bubble-bg'}),
    Object.freeze({key:'chatAiBubbleText',aliases:['--chat-ai-bubble-text'],property:'--chat-ai-bubble-text'}),
    Object.freeze({key:'chatAiBubbleBorder',aliases:['--chat-ai-bubble-border'],property:'--chat-ai-bubble-border'}),
    Object.freeze({key:'chatAiNameColor',aliases:['--chat-ai-name-color'],property:'--chat-ai-name-color'}),
    Object.freeze({key:'chatAiTimeColor',aliases:['--chat-ai-time-color'],property:'--chat-ai-time-color'})
]);

const tokenMap=new Map(themeTokens.map(token=>[token.key,token]));
const extendedTokenMap=new Map(extendedTokenDefinitions.map(token=>[token.key,token]));
const allOwnedProperties=Object.freeze([
    ...themeTokens.map(token=>token.property),
    ...extendedTokenDefinitions.map(token=>token.property)
]);

function normalizeName(value){
    const name=String(value||'').trim();
    if(!name||name.length>40) throw new TypeError('Theme names must contain 1–40 characters.');
    return name;
}

function parseColor(value,label='Theme color'){
    if(value&&is.object(value)&&!is.array(value)){
        const red=Number(value.red??value.r);
        const green=Number(value.green??value.g);
        const blue=Number(value.blue??value.b);
        const rawAlpha=value.alpha??value.a;
        const alpha=rawAlpha===undefined||rawAlpha===null?1:Number(rawAlpha);
        if(![red,green,blue,alpha].every(channel=>is.finite(channel))){
            throw new TypeError(`${label} must provide finite RGB or RGBA channels.`);
        }
        if([red,green,blue].some(channel=>channel<0||channel>255)||alpha<0||alpha>1){
            throw new RangeError(`${label} channels are outside the supported RGB or RGBA range.`);
        }
        return {red:Math.round(red),green:Math.round(green),blue:Math.round(blue),alpha};
    }
    const color=String(value??'').trim();
    if(!color) throw new TypeError(`${label} must be an RGB or RGBA color.`);
    const named=NAMED_COLORS[color.toLowerCase()];
    if(named) return {...named};
    const hexadecimal=color.match(HEX_COLOR);
    if(hexadecimal){
        const hex=hexadecimal[1];
        if(hex.length===3||hex.length===4){
            const channels=[...hex].map(digit=>parseInt(digit+digit,16));
            return {
                red:channels[0],
                green:channels[1],
                blue:channels[2],
                alpha:channels[3]===undefined?1:Number((channels[3]/255).toFixed(4))
            };
        }
        const channels=hex.match(/.{2}/g).map(channel=>parseInt(channel,16));
        return {
            red:channels[0],
            green:channels[1],
            blue:channels[2],
            alpha:channels[3]===undefined?1:Number((channels[3]/255).toFixed(4))
        };
    }
    const functional=color.match(RGB_COLOR);
    if(!functional) throw new TypeError(`${label} must be an RGB or RGBA color.`);
    const channels=functional.slice(2,5).map(Number);
    let alpha=null;
    if(functional[5]!==undefined){
        const rawAlpha=functional[5];
        alpha=rawAlpha.endsWith('%')?Number(rawAlpha.slice(0,-1))/100:Number(rawAlpha);
    }
    if(functional[1].toLowerCase()==='rgba'&&alpha===null){
        throw new TypeError(`${label} must include an alpha value when using RGBA.`);
    }
    if(!channels.every(channel=>is.finite(channel))||(alpha!==null&&!is.finite(alpha))){
        throw new TypeError(`${label} must be an RGB or RGBA color.`);
    }
    if(channels.some(channel=>channel<0||channel>255)||(alpha!==null&&(alpha<0||alpha>1))){
        throw new RangeError(`${label} channels are outside the supported RGB or RGBA range.`);
    }
    return {
        red:Math.round(channels[0]),
        green:Math.round(channels[1]),
        blue:Math.round(channels[2]),
        alpha:alpha===null?1:alpha
    };
}

function formatColor({red,green,blue,alpha=1}){
    const channels=[Math.round(red),Math.round(green),Math.round(blue)];
    if(alpha>=1) return `rgb(${channels.join(', ')})`;
    const normalizedAlpha=Number(alpha.toFixed(4));
    return `rgba(${channels.join(', ')}, ${normalizedAlpha})`;
}

function normalizeColor(value,label='Theme color'){
    return formatColor(parseColor(value,label));
}

function linearizeChannel(channel){
    const srgb=Math.max(0,Math.min(255,channel))/255;
    return srgb<=0.04045?srgb/12.92:((srgb+0.055)/1.055)**2.4;
}

function relativeLuminance(color){
    const rgb=color&&is.object(color)&&'red' in color?color:parseColor(color,'Theme color');
    return 0.2126*linearizeChannel(rgb.red)
        +0.7152*linearizeChannel(rgb.green)
        +0.0722*linearizeChannel(rgb.blue);
}

function compositeOver(foreground,background,backdrop={red:255,green:255,blue:255,alpha:1}){
    const bg=background.alpha<1
        ?{
            red:background.red*background.alpha+backdrop.red*(1-background.alpha),
            green:background.green*background.alpha+backdrop.green*(1-background.alpha),
            blue:background.blue*background.alpha+backdrop.blue*(1-background.alpha),
            alpha:1
        }
        :background;
    const alpha=foreground.alpha??1;
    if(alpha>=1) return {red:foreground.red,green:foreground.green,blue:foreground.blue,alpha:1};
    return {
        red:foreground.red*alpha+bg.red*(1-alpha),
        green:foreground.green*alpha+bg.green*(1-alpha),
        blue:foreground.blue*alpha+bg.blue*(1-alpha),
        alpha:1
    };
}

function contrastBetweenLuminance(left,right){
    const lighter=Math.max(left,right);
    const darker=Math.min(left,right);
    return (lighter+0.05)/(darker+0.05);
}

function contrastRatio(foreground,background,options={}){
    const backdrop=options?.backdrop?parseColor(options.backdrop,'Backdrop color'):{red:255,green:255,blue:255,alpha:1};
    const bg=compositeOver(parseColor(background,'Background color'),backdrop,backdrop);
    const fg=compositeOver(parseColor(foreground,'Foreground color'),bg,backdrop);
    return contrastBetweenLuminance(relativeLuminance(fg),relativeLuminance(bg));
}

function mixChannels(source,target,amount){
    return {
        red:Math.round(source.red+(target.red-source.red)*amount),
        green:Math.round(source.green+(target.green-source.green)*amount),
        blue:Math.round(source.blue+(target.blue-source.blue)*amount),
        alpha:1
    };
}

function ensureReadableColor(foreground,background,options={}){
    let normalizedOptions={};
    if(is.number(options)){
        normalizedOptions={minRatio:options};
    }else if(options&&is.object(options)&&!is.array(options)){
        normalizedOptions=options;
    }else if(options!==undefined&&options!==null){
        throw new TypeError('Contrast options must be an object or a minimum contrast ratio.');
    }
    const minRatio=normalizedOptions.minRatio
        ??normalizedOptions.minContrast
        ??(normalizedOptions.largeText?3:4.5);
    if(!is.finite(minRatio)||minRatio<1||minRatio>21){
        throw new RangeError('Minimum contrast ratio must be between 1 and 21.');
    }
    const backdrop=normalizedOptions.backdrop
        ?parseColor(normalizedOptions.backdrop,'Backdrop color')
        :{red:255,green:255,blue:255,alpha:1};
    const bg=compositeOver(parseColor(background,'Background color'),backdrop,backdrop);
    const bgLuminance=relativeLuminance(bg);

    const white={red:255,green:255,blue:255,alpha:1};
    const black={red:0,green:0,blue:0,alpha:1};
    const whiteContrast=contrastBetweenLuminance(1,bgLuminance);
    const blackContrast=contrastBetweenLuminance(0,bgLuminance);

    if(foreground===undefined||foreground===null||String(foreground).trim()===''){
        const lightFallback=normalizedOptions.lightFallback
            ?parseColor(normalizedOptions.lightFallback,'Light fallback color')
            :white;
        const darkFallback=normalizedOptions.darkFallback
            ?parseColor(normalizedOptions.darkFallback,'Dark fallback color')
            :{red:17,green:24,blue:39,alpha:1};
        const lightOk=contrastBetweenLuminance(relativeLuminance(compositeOver(lightFallback,bg,backdrop)),bgLuminance)>=minRatio;
        const darkOk=contrastBetweenLuminance(relativeLuminance(compositeOver(darkFallback,bg,backdrop)),bgLuminance)>=minRatio;
        if(lightOk&&darkOk) return formatColor(whiteContrast>=blackContrast?lightFallback:darkFallback);
        if(lightOk) return formatColor(lightFallback);
        if(darkOk) return formatColor(darkFallback);
        return formatColor(whiteContrast>=blackContrast?white:black);
    }

    const fg=parseColor(foreground,'Foreground color');
    const initialEffective=compositeOver(fg,bg,backdrop);
    if(contrastBetweenLuminance(relativeLuminance(initialEffective),bgLuminance)>=minRatio){
        return formatColor(fg);
    }

    if(fg.alpha<1){
        const opaqueFg={red:fg.red,green:fg.green,blue:fg.blue,alpha:1};
        if(contrastBetweenLuminance(relativeLuminance(opaqueFg),bgLuminance)>=minRatio){
            let low=fg.alpha;
            let high=1;
            let bestAlpha=1;
            for(let step=0;step<20;step+=1){
                const mid=(low+high)/2;
                const roundedAlpha=Math.min(1,Math.ceil(mid*1000)/1000);
                const candidate=compositeOver({...opaqueFg,alpha:roundedAlpha},bg,backdrop);
                if(contrastBetweenLuminance(relativeLuminance(candidate),bgLuminance)>=minRatio){
                    bestAlpha=roundedAlpha;
                    high=mid;
                }else{
                    low=mid;
                }
            }
            return formatColor({...opaqueFg,alpha:bestAlpha});
        }
    }

    const opaque={red:fg.red,green:fg.green,blue:fg.blue,alpha:1};
    const targetWhite=whiteContrast>=minRatio;
    const targetBlack=blackContrast>=minRatio;

    function searchToward(pole){
        let low=0;
        let high=1;
        let bestAmount=1;
        let bestColor=pole;
        for(let step=0;step<24;step+=1){
            const mid=(low+high)/2;
            const candidate=mixChannels(opaque,pole,mid);
            if(contrastBetweenLuminance(relativeLuminance(candidate),bgLuminance)>=minRatio){
                bestAmount=mid;
                bestColor=candidate;
                high=mid;
            }else{
                low=mid;
            }
        }
        if(contrastBetweenLuminance(relativeLuminance(bestColor),bgLuminance)<minRatio){
            return {color:pole,amount:1,ratio:contrastBetweenLuminance(relativeLuminance(pole),bgLuminance)};
        }
        return {color:bestColor,amount:bestAmount,ratio:contrastBetweenLuminance(relativeLuminance(bestColor),bgLuminance)};
    }

    if(targetWhite&&targetBlack){
        const whiteResult=searchToward(white);
        const blackResult=searchToward(black);
        return formatColor(whiteResult.amount<=blackResult.amount?whiteResult.color:blackResult.color);
    }
    if(targetWhite) return formatColor(searchToward(white).color);
    if(targetBlack) return formatColor(searchToward(black).color);
    return formatColor(whiteContrast>=blackContrast?white:black);
}

function readTokenValue(source,token){
    if(Object.prototype.hasOwnProperty.call(source,token.key)) return source[token.key];
    if(Object.prototype.hasOwnProperty.call(source,token.property)) return source[token.property];
    for(const alias of token.aliases||[]){
        if(Object.prototype.hasOwnProperty.call(source,alias)) return source[alias];
    }
    return undefined;
}

export function themeColorToHex(value){
    const color=normalizeColor(value);
    const channels=color.match(/\d+/g).slice(0,3).map(Number);
    return `#${channels.map(channel=>channel.toString(16).padStart(2,'0')).join('')}`;
}

export default class Theme{
    constructor(input={}){
        this.name=normalizeName(input.name||'My Arcane skin');
        this.scheme=input.scheme==='dark'?'dark':'light';
        const source=input.tokens&&is.object(input.tokens)?input.tokens:{};
        const defaults=this.scheme==='dark'?arcaneDarkThemeTokens:arcaneLightThemeTokens;
        const coreTokens=Object.fromEntries(themeTokens.map(token=>{
            const raw=readTokenValue(source,token);
            return [token.key,normalizeColor(raw??defaults[token.key],token.label)];
        }));
        if(input.ensureContrast===true){
            coreTokens.text=ensureReadableColor(coreTokens.text,coreTokens.background,{minRatio:4.5});
            coreTokens.buttonText=ensureReadableColor(coreTokens.buttonText,coreTokens.primary,{minRatio:4.5});
        }
        this.tokens=Object.freeze(coreTokens);
        const extended={};
        for(const token of extendedTokenDefinitions){
            const raw=readTokenValue(source,token);
            if(raw!==undefined&&raw!==null&&String(raw).trim()!==''){
                extended[token.key]=normalizeColor(raw,token.key);
            }
        }
        if(Object.keys(extended).length>0){
            Object.defineProperty(this,'extendedTokens',{
                value:Object.freeze(extended),
                enumerable:false,
                configurable:true
            });
        }
        Object.freeze(this);
    }

    toJSON(){
        const base={name:this.name,scheme:this.scheme,tokens:{...this.tokens}};
        if(this.extendedTokens) base.extendedTokens={...this.extendedTokens};
        return base;
    }

    apply(root=globalThis.document?.documentElement){
        if(!root) return this;
        Theme.clear(root);
        for(const [key,value] of Object.entries(this.tokens)) root.style.setProperty(tokenMap.get(key).property,value);
        if(this.extendedTokens){
            for(const [key,value] of Object.entries(this.extendedTokens)){
                root.style.setProperty(extendedTokenMap.get(key).property,value);
            }
        }
        root.dataset.arcaneSkin='custom';
        root.dataset.colorScheme=this.scheme;
        return this;
    }

    static clear(root=globalThis.document?.documentElement){
        if(!root) return null;
        for(const property of allOwnedProperties) root.style.removeProperty(property);
        root.removeAttribute('data-arcane-skin');
        return root;
    }

    static fromJSON(value){
        if(value instanceof Theme) return value;
        const parsed=is.string(value)?JSON.parse(value):value;
        const merged=parsed&&is.object(parsed)&&parsed.extendedTokens
            ?{...parsed,tokens:{...parsed.tokens,...parsed.extendedTokens}}
            :parsed;
        return new Theme(merged);
    }

    static ensureReadableColor(foreground,background,options={}){
        return ensureReadableColor(foreground,background,options);
    }

    static contrastRatio(foreground,background,options={}){
        return contrastRatio(foreground,background,options);
    }

    static relativeLuminance(color){
        return relativeLuminance(color);
    }

    static parseColor(color,label='Theme color'){
        return parseColor(color,label);
    }
}

Object.defineProperty(Theme,'extendedTokens',{
    value:extendedTokenDefinitions,
    enumerable:false,
    configurable:true
});
Object.defineProperty(Theme,'ownedProperties',{
    value:allOwnedProperties,
    enumerable:false,
    configurable:true
});
