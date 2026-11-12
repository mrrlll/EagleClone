import {create} from 'zustand';
import {persist} from 'zustand/middleware';
export const useFolderCovers=create<{covers:Record<string,string>;set:(path:string,id:string|null)=>void}>()(persist((set)=>({covers:{},set:(path,id)=>set(state=>{const covers={...state.covers};if(id)covers[path]=id;else delete covers[path];return {covers};})}),{name:'eagleclone.folder-covers.v1'}));
