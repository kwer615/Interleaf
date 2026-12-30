// The title is only a label. It can constrain a lookup, never authorize access to a save.
export function versionedTitle(text){
    const match=typeof text==='string' && /^(.+? v)(\d+)\.(\d+)(?:\.(\d+))?( \(\d+\))?$/iu.exec(text);
    if(!match)return;
    const [,title,major,minor,patch,copy='']=match;
    return {title,major,minor,patch,copy};
}
export function sameSeries(a,b){
    return !!a && !!b && a.title===b.title && a.major===b.major && a.minor===b.minor && a.copy===b.copy;
}
