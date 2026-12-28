/**
 * Self-contained Dec 2026 W3C WebMCP (`document.modelContext`) shim injected into
 * sandboxed Anton apps (`renders.ts`).
 *
 * Why a shim inside the opaque iframe instead of direct cross-origin WebMCP:
 * - Inner apps run with `sandbox="allow-scripts allow-forms"` (`origin === "null"`).
 * - Non-Chrome browsers lack native `document.modelContext`.
 * - Intercepting `document.modelContext` inside the iframe prevents duplicate
 *   opaque-frame registrations in Chrome while relaying tools to `/apps/$slug`,
 *   which mirrors them onto the top-level same-origin `document.modelContext`
 *   AND exposes them to Anton's server-side chat sidebar.
 */
export const WEBMCP_BOOTSTRAP = `(function(){
var p=window.parent;
var NAME_RE=/^[a-zA-Z0-9_.-]{1,64}$/;
var imperative={};
var declarative={};
var inFlight={};
var listeners={toolchange:[],toolactivated:[],toolcancel:[]};
var readyPromises=[];
var notifyTimer=0;
var readyTimer=0;
var readyDone=false;
var formSeq=0;

function post(method,params){
	try{p.postMessage({jsonrpc:"2.0",method:method,params:params},"*")}catch(x){}
}

function clone(v){
	try{return v===undefined?null:JSON.parse(JSON.stringify(v))}catch(x){return null}
}

function makeEvent(type,detail){
	var ev;
	try{ev=new Event(type)}catch(x){ev={type:type}}
	if(detail&&typeof detail==="object"){
		for(var k in detail){
			if(Object.prototype.hasOwnProperty.call(detail,k)){
				try{Object.defineProperty(ev,k,{value:detail[k],enumerable:true})}catch(x){ev[k]=detail[k]}
			}
		}
	}
	return ev;
}

function emit(type,detail){
	var ev=makeEvent(type,detail);
	var list=listeners[type]?listeners[type].slice():[];
	for(var i=0;i<list.length;i++){
		try{list[i].call(modelContext,ev)}catch(x){setTimeout(function(){throw x},0)}
	}
	var handler=modelContext["on"+type];
	if(typeof handler==="function"){
		try{handler.call(modelContext,ev)}catch(x){setTimeout(function(){throw x},0)}
	}
	if(type==="toolactivated"||type==="toolcancel"){
		post("anton/webmcp/event",{type:type,toolName:detail&&detail.toolName?String(detail.toolName):""});
	}
}

function sanitizeAnnotations(raw){
	if(!raw||typeof raw!=="object")return null;
	return {
		readOnlyHint:!!raw.readOnlyHint,
		consequentialHint:!!raw.consequentialHint,
		untrustedContentHint:!!raw.untrustedContentHint,
		debugging:!!raw.debugging
	};
}

function serializeTool(entry){
	return {
		name:entry.name,
		title:entry.title||"",
		description:entry.description||"",
		inputSchema:entry.inputSchema||null,
		outputSchema:entry.outputSchema||null,
		annotations:entry.annotations||null,
		kind:entry.kind||"imperative"
	};
}

function allDescriptors(){
	var out=[],seen={},k;
	for(k in imperative)if(Object.prototype.hasOwnProperty.call(imperative,k)){
		seen[k]=1;
		out.push(serializeTool(imperative[k]));
	}
	for(k in declarative)if(Object.prototype.hasOwnProperty.call(declarative,k)&&!seen[k]){
		out.push(serializeTool(declarative[k]));
	}
	out.sort(function(a,b){return a.name<b.name?-1:a.name>b.name?1:0});
	return out;
}

function pushToolsNow(){
	notifyTimer=0;
	post("anton/webmcp/tools-changed",{tools:allDescriptors()});
}

function schedulePush(){
	emit("toolchange",{});
	clearTimeout(notifyTimer);
	notifyTimer=setTimeout(pushToolsNow,50);
}

function markReady(){
	if(readyDone)return;
	readyDone=true;
	clearTimeout(readyTimer);
	pushToolsNow();
}

function labelFor(el,form){
	var desc=el.getAttribute("toolparamdescription");
	if(desc&&desc.trim())return desc.trim();
	if(el.id){
		var lbl=form.querySelector('label[for="'+String(el.id).replace(/"/g,'\\"')+'"]');
		if(lbl&&lbl.textContent)return lbl.textContent.trim();
	}
	var wrap=el.closest?el.closest("label"):null;
	if(wrap){
		var cloneEl=wrap.cloneNode(true);
		var nested=cloneEl.querySelectorAll("input,select,textarea,button");
		for(var i=0;i<nested.length;i++)if(nested[i].parentNode)nested[i].parentNode.removeChild(nested[i]);
		if(cloneEl.textContent&&cloneEl.textContent.trim())return cloneEl.textContent.trim();
	}
	var aria=el.getAttribute("aria-description")||el.getAttribute("aria-label")||el.getAttribute("placeholder");
	return aria?aria.trim():"";
}

function schemaForForm(form){
	var props={},req=[],seen={};
	var els=form.querySelectorAll("input,select,textarea");
	for(var i=0;i<els.length;i++){
		var el=els[i];
		var type=String(el.type||"").toLowerCase();
		if(type==="submit"||type==="button"||type==="reset"||type==="image"||type==="hidden"||type==="file")continue;
		var name=el.name||el.id;
		if(!name||seen[name])continue;
		seen[name]=1;
		var prop={};
		var tag=el.tagName.toLowerCase();
		if(tag==="select"){
			prop.type="string";
			var opts=el.querySelectorAll("option");
			var vals=[],any=[];
			for(var j=0;j<opts.length;j++){
				var o=opts[j];
				if(o.disabled)continue;
				var val=String(o.value);
				vals.push(val);
				any.push({type:"string","const":val,title:String(o.textContent||val).trim()});
			}
			if(vals.length){
				prop.enum=vals;
				prop.anyOf=any;
			}
		}else if(type==="checkbox"){
			prop.type="boolean";
		}else if(type==="number"||type==="range"){
			prop.type="number";
			if(el.min!=="")prop.minimum=Number(el.min);
			if(el.max!=="")prop.maximum=Number(el.max);
		}else{
			prop.type="string";
		}
		var desc=labelFor(el,form);
		if(desc)prop.description=desc.slice(0,150);
		props[name]=prop;
		if(el.required)req.push(name);
	}
	var schema={type:"object",properties:props};
	if(req.length)schema.required=req;
	return schema;
}

function clearFormHighlights(form){
	try{form.removeAttribute("data-anton-tool-active")}catch(x){}
	var btns=form.querySelectorAll("[data-anton-tool-submit-active]");
	for(var i=0;i<btns.length;i++)btns[i].removeAttribute("data-anton-tool-submit-active");
}

function execDeclarativeForm(form,name,args){
	return new Promise(function(resolve,reject){
		try{if(typeof form.scrollIntoView==="function")form.scrollIntoView({block:"nearest"})}catch(x){}
		clearFormHighlights(form);
		form.setAttribute("data-anton-tool-active","true");
		var filled={};
		if(args&&typeof args==="object"){
			var els=form.querySelectorAll("input,select,textarea");
			for(var i=0;i<els.length;i++){
				var el=els[i];
				var key=el.name||el.id;
				if(!key||!Object.prototype.hasOwnProperty.call(args,key))continue;
				var val=args[key];
				if(el.type==="checkbox"){
					el.checked=!!val;
					filled[key]=el.checked;
				}else if(el.type==="radio"){
					el.checked=String(el.value)===String(val);
					if(el.checked)filled[key]=el.value;
				}else{
					el.value=val===null||val===undefined?"":String(val);
					filled[key]=el.value;
				}
				el.dispatchEvent(new Event("input",{bubbles:true}));
				el.dispatchEvent(new Event("change",{bubbles:true}));
			}
		}
		emit("toolactivated",{toolName:name});
		var onReset=function(){
			clearFormHighlights(form);
			emit("toolcancel",{toolName:name});
		};
		form.addEventListener("reset",onReset,{once:true});
		if(!form.hasAttribute("toolautosubmit")){
			var submitBtn=form.querySelector('button[type="submit"],input[type="submit"],button:not([type])');
			if(submitBtn)submitBtn.setAttribute("data-anton-tool-submit-active","true");
			resolve({status:"populated_awaiting_user_submit",fields:filled});
			return;
		}
		var responded=null;
		var ev=makeEvent("submit",{bubbles:true,cancelable:true});
		try{Object.defineProperty(ev,"agentInvoked",{value:true,enumerable:true})}catch(x){ev.agentInvoked=true}
		try{
			Object.defineProperty(ev,"respondWith",{
				value:function(promise){
					responded=Promise.resolve(promise);
				},
				enumerable:true
			});
		}catch(x){
			ev.respondWith=function(promise){responded=Promise.resolve(promise)};
		}
		form.dispatchEvent(ev);
		form.removeEventListener("reset",onReset);
		clearFormHighlights(form);
		if(responded){
			responded.then(resolve,reject);
		}else{
			resolve({status:"submitted",fields:filled});
		}
	});
}

function scanForms(){
	if(!document.querySelectorAll)return;
	var next={};
	var forms=document.querySelectorAll("form[toolname][tooldescription]");
	for(var i=0;i<forms.length;i++){
		var form=forms[i];
		var name=(form.getAttribute("toolname")||"").trim();
		var desc=(form.getAttribute("tooldescription")||"").trim();
		if(!NAME_RE.test(name)||!desc)continue;
		if(!form.getAttribute("data-anton-tool-id"))form.setAttribute("data-anton-tool-id",String(++formSeq));
		(function(f,n,d){
			next[n]={
				name:n,
				title:"",
				description:d.slice(0,500),
				inputSchema:schemaForForm(f),
				outputSchema:null,
				annotations:{
					readOnlyHint:false,
					consequentialHint:!f.hasAttribute("toolautosubmit"),
					untrustedContentHint:false,
					debugging:false
				},
				kind:"declarative",
				execute:function(args){return execDeclarativeForm(f,n,args)}
			};
		})(form,name,desc);
	}
	var before=JSON.stringify(Object.keys(declarative).sort().map(function(k){return serializeTool(declarative[k])}));
	var after=JSON.stringify(Object.keys(next).sort().map(function(k){return serializeTool(next[k])}));
	if(before!==after){
		declarative=next;
		schedulePush();
	}
}

function runToolByName(name,args,callId){
	var entry=imperative[name]||declarative[name];
	if(!entry){
		return Promise.reject(new Error('Unknown WebMCP tool "'+name+'"'));
	}
	var controller=typeof AbortController==="function"?new AbortController():null;
	if(callId&&controller)inFlight[callId]=controller;
	emit("toolactivated",{toolName:name});
	var clean=function(){if(callId)delete inFlight[callId]};
	return new Promise(function(resolve,reject){
		var signal=controller?controller.signal:undefined;
		var onAbort=function(){
			emit("toolcancel",{toolName:name});
			reject(new DOMException("Tool execution aborted.","AbortError"));
		};
		if(signal){
			if(signal.aborted){clean();onAbort();return}
			signal.addEventListener("abort",onAbort,{once:true});
		}
		var out;
		try{
			out=entry.execute(args&&typeof args==="object"?args:{},{signal:signal});
		}catch(err){
			if(signal)signal.removeEventListener("abort",onAbort);
			clean();
			reject(err);
			return;
		}
		Promise.resolve(out).then(
			function(val){
				if(signal)signal.removeEventListener("abort",onAbort);
				clean();
				resolve(val);
			},
			function(err){
				if(signal)signal.removeEventListener("abort",onAbort);
				clean();
				reject(err);
			}
		);
	});
}

function buildSnapshot(){
	var headings=[];
	var hs=document.querySelectorAll?document.querySelectorAll("h1,h2,h3"):[];
	for(var i=0;i<hs.length&&i<20;i++){
		var t=String(hs[i].textContent||"").replace(/\\s+/g," ").trim();
		if(t)headings.push(t.slice(0,120));
	}
	var fields={};
	var controls=document.querySelectorAll?document.querySelectorAll("input,select,textarea"):[];
	for(var j=0;j<controls.length&&j<60;j++){
		var el=controls[j];
		var tp=String(el.type||"").toLowerCase();
		if(tp==="password"||tp==="hidden"||tp==="file"||tp==="button"||tp==="submit")continue;
		var key=el.name||el.id||el.tagName.toLowerCase()+j;
		fields[key]=tp==="checkbox"||tp==="radio"?!!el.checked:String(el.value||"").slice(0,300);
	}
	var storageKeys=[];
	try{
		for(var s=0;s<window.localStorage.length&&s<40;s++){
			var sk=window.localStorage.key(s);
			if(sk)storageKeys.push(sk);
		}
	}catch(x){}
	var text="";
	try{
		text=String((document.body&&(document.body.innerText||document.body.textContent))||"").replace(/\\s+/g," ").trim().slice(0,6000);
	}catch(x){}
	return {
		title:document.title||"",
		state:window.anton&&window.anton.state!==undefined?clone(window.anton.state):null,
		fields:fields,
		storageKeys:storageKeys,
		headings:headings,
		visibleText:text,
		tools:allDescriptors()
	};
}

var modelContext={
	ontoolactivated:null,
	ontoolcancel:null,
	addEventListener:function(type,fn){
		if(!listeners[type]||typeof fn!=="function")return;
		if(listeners[type].indexOf(fn)===-1)listeners[type].push(fn);
	},
	removeEventListener:function(type,fn){
		if(!listeners[type])return;
		listeners[type]=listeners[type].filter(function(item){return item!==fn});
	},
	dispatchEvent:function(ev){
		if(!ev||!ev.type)return false;
		emit(ev.type,ev);
		return true;
	},
	registerTool:function(def,options){
		return new Promise(function(resolve,reject){
			if(!def||typeof def!=="object"){reject(new TypeError("Tool definition must be an object."));return}
			var name=String(def.name||"").trim();
			if(!NAME_RE.test(name)){reject(new TypeError("Invalid WebMCP tool name: "+name));return}
			if(typeof def.execute!=="function"){reject(new TypeError('Tool "'+name+'" requires an execute function.'));return}
			if(options&&options.signal&&options.signal.aborted){resolve();return}
			var entry={
				name:name,
				title:typeof def.title==="string"?def.title.slice(0,120):"",
				description:typeof def.description==="string"?def.description.slice(0,500):"",
				inputSchema:def.inputSchema&&typeof def.inputSchema==="object"?clone(def.inputSchema):{type:"object",properties:{}},
				outputSchema:def.outputSchema&&typeof def.outputSchema==="object"?clone(def.outputSchema):null,
				annotations:sanitizeAnnotations(def.annotations),
				kind:"imperative",
				execute:def.execute
			};
			imperative[name]=entry;
			if(options&&options.signal&&typeof options.signal.addEventListener==="function"){
				options.signal.addEventListener("abort",function(){
					if(imperative[name]===entry){
						delete imperative[name];
						schedulePush();
					}
				},{once:true});
			}
			schedulePush();
			resolve();
		});
	},
	waitForToolsUntil:function(promise){
		if(!promise)return;
		var wrapped=Promise.resolve(promise).catch(function(){});
		readyPromises.push(wrapped);
		if(!readyTimer)readyTimer=setTimeout(markReady,10000);
		var snapshot=readyPromises.slice();
		Promise.all(snapshot).then(function(){
			if(readyPromises.length===snapshot.length)markReady();
		});
	},
	getTools:function(){
		return Promise.resolve(allDescriptors().map(function(t){
			return {
				name:t.name,
				title:t.title,
				description:t.description,
				origin:location.origin,
				inputSchema:t.inputSchema,
				outputSchema:t.outputSchema,
				annotations:t.annotations,
				source:window
			};
		}));
	},
	executeTool:function(toolOrName,inputObject,options){
		var name=typeof toolOrName==="string"?toolOrName:toolOrName&&typeof toolOrName.name==="string"?toolOrName.name:"";
		if(!name)return Promise.reject(new TypeError("Tool name is required."));
		var cid="local_"+Math.random().toString(36).slice(2);
		var signal=options&&options.signal;
		var onAbort=function(){if(inFlight[cid])inFlight[cid].abort()};
		if(signal&&typeof signal.addEventListener==="function"){
			if(signal.aborted)return Promise.reject(new DOMException("Tool execution aborted.","AbortError"));
			signal.addEventListener("abort",onAbort,{once:true});
		}
		return runToolByName(name,inputObject,cid).finally(function(){
			if(signal&&typeof signal.removeEventListener==="function")signal.removeEventListener("abort",onAbort);
		});
	}
};

try{
	Object.defineProperty(document,"modelContext",{value:modelContext,configurable:true,enumerable:true});
}catch(x){
	try{document.modelContext=modelContext}catch(y){}
}

window.addEventListener("message",function(e){
	if(e.source!==p)return;
	var d=e.data;
	if(!d||d.jsonrpc!=="2.0"||typeof d.method!=="string")return;
	var q=d.params||{};
	if(d.method==="anton/webmcp/call"){
		var callId=String(q.callId||"");
		runToolByName(String(q.name||""),q.arguments,callId).then(
			function(result){post("anton/webmcp/result",{callId:callId,result:clone(result),isError:false})},
			function(err){post("anton/webmcp/result",{callId:callId,isError:true,error:String(err&&err.message||err)})}
		);
	}else if(d.method==="anton/webmcp/cancel"){
		var cancelId=String(q.callId||"");
		if(cancelId&&inFlight[cancelId]){
			inFlight[cancelId].abort();
			delete inFlight[cancelId];
		}
	}else if(d.method==="anton/webmcp/snapshot"){
		post("anton/webmcp/snapshot-result",{id:String(q.id||""),snapshot:buildSnapshot()});
	}
});

function init(){
	scanForms();
	if(window.MutationObserver&&document.documentElement){
		var mo=new MutationObserver(function(){scanForms()});
		mo.observe(document.documentElement,{
			subtree:true,
			childList:true,
			attributes:true,
			attributeFilter:["toolname","tooldescription","toolautosubmit","toolparamdescription"]
		});
	}
	if(!readyPromises.length)pushToolsNow();
}

if(document.readyState==="loading"){
	document.addEventListener("DOMContentLoaded",init,{once:true});
}else{
	setTimeout(init,0);
}
})();`.replace(/\n\t*/g, '');
