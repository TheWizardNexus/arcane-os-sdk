let libraryPromise=null;

function resolveChartLibrary(){
    return globalThis.window?.uPlot??globalThis.uPlot;
}

function loadChartLibrary(){
    const existing=resolveChartLibrary();
    if(existing){
        return Promise.resolve(existing);
    }

    if(libraryPromise){
        return libraryPromise;
    }

    const documentObject=globalThis.document;
    if(!documentObject?.createElement||!documentObject?.head){
        return Promise.reject(new Error('Unable to load the chart library'));
    }

    libraryPromise=new Promise(
        function loadChartLibraryPromise(resolve,reject){
            const script=documentObject.createElement('script');

            script.src=new URL('./uPlot.iife.min.js',import.meta.url).href;
            script.addEventListener(
                'load',
                ()=>{
                    const library=resolveChartLibrary();
                    return library
                        ?resolve(library)
                        :reject(new Error('uPlot did not initialize'));
                }
            );
            script.addEventListener(
                'error',
                ()=>reject(new Error('Unable to load the chart library'))
            );

            documentObject.head.append(script);
        }
    );

    return libraryPromise;
}

export default loadChartLibrary;
