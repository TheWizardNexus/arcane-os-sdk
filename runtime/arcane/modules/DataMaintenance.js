import './DBOPFS.js';
import {hasConversationEntry,hasUserEntry} from './ChatRecords.js';
import {hasMemoryContent} from './MemoryRecords.js';
import {arcaneEvents} from 'arcane-os/event-manager';

function resolveDBOPFS(){
    return globalThis.window?.dbopfs??globalThis.dbopfs;
}

async function clearEmptyChatsAndMemories(){
    const database=await waitForDBOPFS();

    const chatFileNames=await database.getAllKeys('chats');
    const emptyChats=[];

    for(let i=0;i<chatFileNames.length;i++){
        const chat=await database.get(
            'chats',
            chatFileNames[i],
            true
        );

        if(!hasConversationEntry(chat)){
            emptyChats.push(chatFileNames[i]);
        }
    }

    const memoryFileNames=await database.getAllKeys('memories');
    const associatedMemories=new Set(
        emptyChats.map(chatFileName=>`memory-${chatFileName}`)
    );
    const emptyMemories=new Set();

    for(let i=0;i<memoryFileNames.length;i++){
        const memory=await database.get(
            'memories',
            memoryFileNames[i],
            true
        );

        if(
            associatedMemories.has(memoryFileNames[i])
            || !hasMemoryContent(memory)
        ){
            emptyMemories.add(memoryFileNames[i]);
        }
    }

    const chatResults=await database.deleteMany('chats',emptyChats);
    const memoryResults=await database.deleteMany(
        'memories',
        Array.from(emptyMemories)
    );
    const deletedChats=chatResults.filter(
        result=>result.status==='fulfilled'
    ).length;
    const deletedMemories=memoryResults.filter(
        result=>result.status==='fulfilled'
    ).length;

    return {
        checkedChats:chatFileNames.length,
        checkedMemories:memoryFileNames.length,
        deletedChats:deletedChats,
        deletedMemories:deletedMemories,
        failed:(emptyChats.length-deletedChats)
            +(emptyMemories.size-deletedMemories)
    };
}

function waitForDBOPFS(){
    const existing=resolveDBOPFS();
    if(existing?.ready){
        return Promise.resolve(existing);
    }

    return new Promise(
        function waitForDBOPFSPromise(resolve){
            let settled=false;
            let unsubscribe;
            function ready(){
                const current=resolveDBOPFS();
                if(settled||current?.ready!==true){
                    return;
                }
                settled=true;
                unsubscribe?.();
                resolve(current);
            }

            unsubscribe=arcaneEvents.subscribe(
                'dbopfs-ready',
                ready
            );

            if(resolveDBOPFS()?.ready){
                ready();
            }
        }
    );
}

export {
    clearEmptyChatsAndMemories,
    hasConversationEntry,
    hasMemoryContent,
    hasUserEntry
};
