/** CSS values sent from the app shell into the isolated demo document. */
export const DEMO_THEME_TOKENS = [
	"background", "card", "foreground", "muted-foreground", "border",
] as const;

export const DEMO_THEME_STYLE = `<style>
:root {
	color-scheme: dark light;
	--background: #141414;
	--card: #1c1c1c;
	--foreground: #e6e6e6;
	--muted-foreground: #a1a1a1;
	--border: #434343;
	background: var(--card);
	color: var(--foreground);
}
@media (prefers-color-scheme: light) {
	:root {
		--background: #f6f6f6;
		--card: #fff;
		--foreground: #202124;
		--muted-foreground: #60646c;
		--border: #cacdd3;
	}
}
</style>`;

/** Put the defaults before the demo's styles and startup scripts. */
export function withDemoTheme(html: string): string {
	const entry = /^(?:\uFEFF)?\s*(?:<!doctype[^>]*>\s*)?(?:<html\b[^>]*>\s*)?(?:<head\b[^>]*>)?/i;
	return html.replace(entry, (prefix) => prefix + DEMO_THEME_STYLE);
}

export const DEMO_BRIDGE_SCRIPT = `<script>(function(){
var send=function(m){try{parent.postMessage(m,"*")}catch(e){}};
var post=function(){
var b=document.body;
if(!b){send({type:"demo-resize",height:document.documentElement.scrollHeight});return}
var h=Math.max(b.scrollHeight,b.getBoundingClientRect().height);
var cs=getComputedStyle(b);
h+=(parseFloat(cs.marginTop)||0)+(parseFloat(cs.marginBottom)||0);
send({type:"demo-resize",height:Math.ceil(h)})
};
if(typeof ResizeObserver!=="undefined"){
var resize=new ResizeObserver(post);
resize.observe(document.documentElement);
if(document.body)resize.observe(document.body);
}
window.addEventListener("message",function(e){
var data=e.data;
if(e.source!==parent||!data)return;
if(data.type==="demo-visibility"&&typeof data.visible==="boolean"){
	document.documentElement.dataset.lhVisible=String(data.visible);
	window.dispatchEvent(new CustomEvent("lh-visibility-change",{detail:{visible:data.visible}}));
	return;
}
if(data.type!=="demo-theme"||
	(data.mode!=="dark"&&data.mode!=="light")||!data.tokens)return;
var root=document.documentElement;
root.dataset.lhTheme=data.mode;
root.style.colorScheme=data.mode;
for(var key of ${JSON.stringify(DEMO_THEME_TOKENS)}){
	var value=data.tokens[key];
	if(typeof value==="string"&&CSS.supports("color",value))root.style.setProperty("--"+key,value);
	else root.style.removeProperty("--"+key);
}
window.dispatchEvent(new CustomEvent("lh-theme-change",{detail:{mode:data.mode}}));
});
window.addEventListener("resize",post);
window.addEventListener("load",post);
window.addEventListener("error",function(e){send({type:"demo-error",message:e.message||String(e)})});
setTimeout(post,50);
setTimeout(post,400);
})();</script>`;

/** Inject the bridge before </body> (or at the end of a body-less document). */
export function buildDemoSrcDoc(html: string): string {
	const themed = withDemoTheme(html);
	if (/<\/body\s*>/i.test(themed)) return themed.replace(/<\/body\s*>/i, () => `${DEMO_BRIDGE_SCRIPT}</body>`);
	return `${themed}${DEMO_BRIDGE_SCRIPT}`;
}
