import Is from 'strong-type';
const is=new Is(false);

import {
    APP_LOCAL_STORAGE_PREFIX,
    resolveBrowserApplicationId
} from './AppDataScope.js';
import {
    createArcaneEventSource,
    projectArcaneDOMEvent
} from 'arcane-os/event-manager';

const PUBLISH_DBLS_READY=Symbol('publish-dbls-ready');
const dblsEventTypes={
    ready:'dbls-ready'
};
const dblsReasons={
    ready:'local-storage-adapter-ready'
};
export const DBLS_EVENT_TYPES={...dblsEventTypes};
export const DBLS_REASONS={...dblsReasons};

class DBLS {
    #events;

    constructor({
        applicationId=null,
        documentObject=globalThis.document,
        storage=globalThis.localStorage
    }={}) {
        const hostWindow=globalThis.window;
        if(hostWindow?.dbls){
            return hostWindow.dbls;
        }

        if(!storage
            ||!is.function(storage.getItem)
            ||!is.function(storage.setItem)){
            const error=new Error('Local storage is unavailable in this browser.');
            error.code='APP_DATA_STORAGE_UNAVAILABLE';
            throw error;
        }

        this.applicationId=resolveBrowserApplicationId({
            applicationId,
            documentObject
        });
        this.storage=storage;
        this.storagePrefix=`${APP_LOCAL_STORAGE_PREFIX}${this.applicationId}:`;
        this.#events=createArcaneEventSource(this,{
            source:'dbls',
            eventTypes:Object.values(dblsEventTypes)
        });
    }

    ready=false;

    storageKey(key='') {
        return `${this.storagePrefix}${String(key)}`;
    }

    logicalKeys() {
        const keys=[];
        for(let index=0;index<this.storage.length;index++){
            const key=this.storage.key(index);
            if(key?.startsWith(this.storagePrefix)){
                keys.push(key.slice(this.storagePrefix.length));
            }
        }
        return keys;
    }

    // Set an item
    set(key='', value) {
        if(!is.string(value) && !is.number(value)){
            value=JSON.stringify(value);
        }
        this.storage.setItem(this.storageKey(key), value);
    }

    // Add new functionality: Set multiple items
    setMany(items) {
        const keys = Object.keys(items);
        for (let i = 0; i < keys.length; i++) {
            this.set(keys[i],items[keys[i]]);
        }
    }

    // Get an item
    get(key) {
        const item = this.storage.getItem(this.storageKey(key));
        try{
            return JSON.parse(item);
        }catch(err){
            return item;
        }
    }

    // Add new functionality: Get many items
    getMany(keys=[]) {
        const items={};
        for (let i = 0; i < keys.length; i++) {
            const item=this.storage.getItem(this.storageKey(keys[i]));
            try{
                items[keys[i]]=JSON.parse(item);
            }catch(err){
                items[keys[i]]=item;
            }
        }

        return items;
    }

    // Add new functionality: Get many items whose keys include a subString
    filterKeyIncludes(subString='') {
        const items={};
        const keys=this.logicalKeys();
        
        for (let i = 0; i < keys.length; i++) {
            //console.log(keys[i],subString);
            if(!keys[i].includes(subString)){
                continue;
            }
            const item=this.storage.getItem(this.storageKey(keys[i]));
            try{
                items[keys[i]]=JSON.parse(item);
            }catch(err){
                items[keys[i]]=item;
            }
        }

        return items;
    }

    // Add new functionality: Get all items
    getAll() {
        const items = {};
        const keys=this.logicalKeys();
        for (let i = 0; i < keys.length; i++) {
            const key=keys[i];
            items[key] = this.storage.getItem(this.storageKey(key));
        }
        return items;
    }

    // Remove an item
    delete(key) {
        this.storage.removeItem(this.storageKey(key));
    }

    // Add new functionality: Remove multiple items
    deleteMany(keys) {
        for (let i = 0; i < keys.length; i++) {
            this.storage.removeItem(this.storageKey(keys[i]));
        }
    }

    // Clear all items
    clear() {
        const keys=this.logicalKeys();
        for(let index=0;index<keys.length;index++){
            this.storage.removeItem(this.storageKey(keys[index]));
        }
    }

    // Get all keys
    getAllKeys() {
        return this.logicalKeys();
    }

    // Check if a key exists
    hasKey(key) {
        return this.storage.getItem(this.storageKey(key)) !== null;
    }

    // Add new functionality: Get item count
    count() {
        return this.logicalKeys().length;
    }

    [PUBLISH_DBLS_READY](){
        const detail={
            dbls:this,
            applicationId:this.applicationId,
            reason:dblsReasons.ready
        };
        const {occurrence}=this.#events.dispatch(
            dblsEventTypes.ready,
            detail,
            {
                operationId:`dbls-ready-${this.#events.instanceId}`,
                publicDetail:{
                    applicationId:this.applicationId,
                    ready:true,
                    reason:dblsReasons.ready
                }
            }
        );
        const hostWindow=globalThis.window;
        if(hostWindow){
            projectArcaneDOMEvent(hostWindow,occurrence);
        }
    }
}

const hostWindow=globalThis.window;
if(hostWindow&&!is.function(hostWindow.dbls?.get)){
    const storageAvailable=Boolean(globalThis.localStorage&&is.function(globalThis.localStorage.getItem));
    if(storageAvailable){
        hostWindow.dbls=new DBLS();
        hostWindow.dbls.ready=true;

        hostWindow.dbls[PUBLISH_DBLS_READY]();
    }
}

export default DBLS;
