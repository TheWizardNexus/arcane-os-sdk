import Is from 'strong-type';
const is=new Is(false);

const runtimeOverrides=new WeakMap();
const runtimeOptionOverrides=new WeakMap();
const AI_RUNTIME_OPTION_KEYS=['textOnly','speech','stt','tts'];

function requireUser(user){
    if(!user||!is.object(user)){
        throw new TypeError('An AI preference owner is required.');
    }
}

function isPlainOptionRecord(value){
    if(!value||!is.object(value)||is.array(value)){
        return false;
    }
    const prototype=Object.getPrototypeOf(value);
    return prototype===Object.prototype||prototype===null;
}

/**
 * Normalizes and validates speech opt-out runtime initialization options.
 */
export function normalizeAIPreferenceRuntimeOptions(options){
    if(options===undefined){
        return null;
    }
    if(!isPlainOptionRecord(options)){
        throw new TypeError('AI runtime options must be a plain object.');
    }
    const descriptors=Object.getOwnPropertyDescriptors(options);
    for(const key of Reflect.ownKeys(descriptors)){
        if(is.symbol(key)||!AI_RUNTIME_OPTION_KEYS.includes(key)){
            throw new TypeError('AI runtime options contain an unknown option.');
        }
        if(!Object.hasOwn(descriptors[key],'value')){
            throw new TypeError(`AI runtime options.${key} must be a data property.`);
        }
    }
    const textOnly=Object.hasOwn(descriptors,'textOnly')
        ?descriptors.textOnly.value
        :undefined;
    const speech=Object.hasOwn(descriptors,'speech')
        ?descriptors.speech.value
        :undefined;
    const stt=Object.hasOwn(descriptors,'stt')
        ?descriptors.stt.value
        :undefined;
    const tts=Object.hasOwn(descriptors,'tts')
        ?descriptors.tts.value
        :undefined;
    if(textOnly!==undefined&&!is.boolean(textOnly)){
        throw new TypeError('AI runtime textOnly must be a boolean.');
    }
    if(speech!==undefined&&!is.boolean(speech)){
        throw new TypeError('AI runtime speech must be a boolean.');
    }
    if(stt!==undefined&&stt!==null&&!is.boolean(stt)){
        throw new TypeError('AI runtime stt must be a boolean or null.');
    }
    if(tts!==undefined&&tts!==null&&!is.boolean(tts)){
        throw new TypeError('AI runtime tts must be a boolean or null.');
    }
    if(textOnly===true&&speech===true){
        throw new TypeError('AI runtime options cannot combine textOnly: true with speech: true.');
    }
    if(textOnly===true&&(stt===true||tts===true)){
        throw new TypeError('AI runtime options cannot enable stt or tts when textOnly is true.');
    }
    if(speech===false&&(stt===true||tts===true)){
        throw new TypeError('AI runtime options cannot enable stt or tts when speech is false.');
    }
    if(speech===true&&(stt===false||stt===null)&&(tts===false||tts===null)){
        throw new TypeError('AI runtime options cannot disable both stt and tts when speech is true.');
    }
    const normalized={};
    if(textOnly!==undefined)normalized.textOnly=textOnly;
    if(speech!==undefined)normalized.speech=speech;
    if(stt!==undefined)normalized.stt=stt;
    if(tts!==undefined)normalized.tts=tts;
    return Object.freeze(normalized);
}

function applyRuntimeOptionOverride(user,normalizedOptions){
    if(normalizedOptions&&Object.keys(normalizedOptions).length>0){
        runtimeOptionOverrides.set(user,normalizedOptions);
    }else{
        runtimeOptionOverrides.delete(user);
    }
}

/**
 * Sets an in-memory preference tuple and/or speech initialization options for
 * the current page without writing them back to the user entity. Passing null
 * removes the page-only override.
 */
export function setAIPreferenceRuntimeOverride(user,preferences,options){
    requireUser(user);

    const normalizedOptions=options===null
        ?null
        :normalizeAIPreferenceRuntimeOptions(options);

    if(preferences===undefined&&options===undefined){
        throw new TypeError('An AI runtime preference tuple must contain six entries.');
    }
    if(preferences!==undefined&&preferences!==null
        &&(!is.array(preferences)||preferences.length!==6)){
        throw new TypeError('An AI runtime preference tuple must contain six entries.');
    }

    if(preferences===null){
        runtimeOverrides.delete(user);
        applyRuntimeOptionOverride(user,normalizedOptions);
        return null;
    }

    if(preferences!==undefined){
        const snapshot=Object.freeze([...preferences]);
        runtimeOverrides.set(user,snapshot);
        applyRuntimeOptionOverride(user,normalizedOptions);
        return snapshot;
    }

    applyRuntimeOptionOverride(user,normalizedOptions);
    return getAIPreferencesForRuntime(user);
}

export function getAIPreferencesForRuntime(user){
    requireUser(user);
    return runtimeOverrides.get(user)||user.preferredModels;
}

/**
 * Returns the page-only AI initialization options set for the user, or null.
 */
export function getAIPreferenceRuntimeOptions(user){
    requireUser(user);
    const options=runtimeOptionOverrides.get(user);
    return options?{...options}:null;
}
