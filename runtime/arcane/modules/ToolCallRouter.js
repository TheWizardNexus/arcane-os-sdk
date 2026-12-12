import Is from 'strong-type';
const is=new Is(false);

import { arcaneLogging } from 'arcane-os/logging';

const OMITTED_ARGUMENT=Symbol('arcane-omitted-tool-argument');

function isPlainRecord(value){
    if(!value||!is.object(value)||is.array(value)){
        return false;
    }
    const prototype=Object.getPrototypeOf(value);
    return prototype===Object.prototype||prototype===null;
}

function argumentError(message,code='AI_TOOL_ARGUMENTS_INVALID',cause){
    const error=cause===undefined
        ?new Error(message)
        :new Error(message,{cause});
    error.code=code;
    return error;
}

function resolveToolSchema(toolName='',options={}){
    if(isPlainRecord(options.schema)){
        return options.schema;
    }
    if(toolName&&isPlainRecord(options.schemas)&&isPlainRecord(options.schemas[toolName])){
        return options.schemas[toolName];
    }
    if(toolName&&is.array(options.tools)){
        const matched=options.tools.find(
            tool=>tool?.function?.name===toolName||tool?.name===toolName
        );
        if(isPlainRecord(matched)){
            return matched;
        }
    }
    return null;
}

function extractParametersSchema(schemaOrTool){
    if(!isPlainRecord(schemaOrTool)){
        return null;
    }
    if(isPlainRecord(schemaOrTool.function?.parameters)){
        return schemaOrTool.function.parameters;
    }
    if(isPlainRecord(schemaOrTool.parameters)){
        return schemaOrTool.parameters;
    }
    return schemaOrTool;
}

function toolRequiresMessage(schemaOrTool,defaultRequired=false){
    if(schemaOrTool?.requireMessage===false
        ||schemaOrTool?.function?.requireMessage===false
        ||schemaOrTool?.['x-arcane-require-message']===false
        ||schemaOrTool?.function?.['x-arcane-require-message']===false){
        return false;
    }
    if(schemaOrTool?.requireMessage===true
        ||schemaOrTool?.function?.requireMessage===true
        ||schemaOrTool?.['x-arcane-require-message']===true
        ||schemaOrTool?.function?.['x-arcane-require-message']===true){
        return true;
    }
    return Boolean(defaultRequired);
}

function schemaTypes(schema){
    if(!isPlainRecord(schema)){
        return [];
    }
    const types=[];
    if(is.string(schema.type)){
        types.push(schema.type);
    }else if(is.array(schema.type)){
        for(const item of schema.type){
            if(is.string(item))types.push(item);
        }
    }
    for(const combiner of [schema.anyOf,schema.oneOf]){
        if(!is.array(combiner))continue;
        for(const branch of combiner){
            for(const branchType of schemaTypes(branch)){
                if(!types.includes(branchType))types.push(branchType);
            }
        }
    }
    return types;
}

function schemaAllowsType(schema,targetType){
    return schemaTypes(schema).includes(targetType);
}

function schemaAllowsNull(schema){
    return schema?.nullable===true||schemaAllowsType(schema,'null');
}

function pickSubSchema(value,schema){
    if(!isPlainRecord(schema)){
        return null;
    }
    if(schema.type||schema.properties||schema.items){
        return schema;
    }
    for(const combiner of [schema.anyOf,schema.oneOf]){
        if(!is.array(combiner))continue;
        const match=combiner.find(branch=>{
            const types=schemaTypes(branch);
            if(value===null)return types.includes('null');
            if(is.array(value))return types.includes('array');
            if(isPlainRecord(value))return types.includes('object');
            if(is.string(value))return types.includes('string');
            if(is.boolean(value))return types.includes('boolean');
            if(is.number(value)&&is.finite(value)){
                return is.integer(value)
                    ?types.includes('integer')||types.includes('number')
                    :types.includes('number');
            }
            return false;
        });
        if(isPlainRecord(match)){
            return match;
        }
    }
    return schema;
}

function extractTextContent(content){
    if(is.string(content)){
        return content.trim();
    }
    if(!is.array(content)){
        return '';
    }
    const parts=[];
    for(const part of content){
        if(is.string(part)&&part.trim()){
            parts.push(part.trim());
        }else if(isPlainRecord(part)&&is.string(part.text)&&part.text.trim()){
            parts.push(part.text.trim());
        }
    }
    return parts.join('\n').trim();
}

function resolveToolMessage(callOrArgs={},context={}){
    let args=null;
    if(isPlainRecord(callOrArgs?.function)){
        try{
            const parsed=is.string(callOrArgs.function.arguments)
                ?JSON.parse(callOrArgs.function.arguments)
                :callOrArgs.function.arguments;
            if(isPlainRecord(parsed))args=parsed;
        }catch{
            args=null;
        }
    }else if(isPlainRecord(callOrArgs)){
        args=callOrArgs;
    }

    if(is.string(args?.message)&&args.message.trim()){
        return args.message.trim();
    }
    if(is.string(context.fallbackMessage)&&context.fallbackMessage.trim()){
        return context.fallbackMessage.trim();
    }
    const choiceText=extractTextContent(
        context.choiceContent??context.choice?.message?.content??context.message?.content
    );
    if(choiceText){
        return choiceText;
    }
    if(is.string(context.siblingMessage)&&context.siblingMessage.trim()){
        return context.siblingMessage.trim();
    }
    const toolDescription=context.toolDescription
        ??context.tool?.function?.description
        ??context.tool?.description
        ??context.schema?.function?.description
        ??context.schema?.description;
    if(is.string(toolDescription)&&toolDescription.trim()){
        return toolDescription.trim();
    }
    const name=context.name||callOrArgs?.function?.name||'';
    if(is.string(name)&&name.trim()){
        return `Running ${name.trim().replace(/[_-]+/gu,' ')}.`;
    }
    return '';
}

function validateNumericBounds(value,schema,pathLabel,expectInteger){
    if(!is.number(value)||!is.finite(value)){
        throw argumentError(
            `${pathLabel} must be a finite ${expectInteger?'integer':'number'}.`,
            'AI_TOOL_ARGUMENTS_INVALID'
        );
    }
    if(expectInteger&&!is.integer(value)){
        throw argumentError(
            `${pathLabel} must be an integer.`,
            'AI_TOOL_ARGUMENTS_INVALID'
        );
    }
    if(is.number(schema.minimum)&&is.finite(schema.minimum)){
        if(schema.exclusiveMinimum===true?value<=schema.minimum:value<schema.minimum){
            throw argumentError(
                `${pathLabel} must be ${schema.exclusiveMinimum===true?'greater than':'at least'} ${schema.minimum}.`,
                'AI_TOOL_ARGUMENTS_INVALID'
            );
        }
    }
    if(is.number(schema.exclusiveMinimum)&&is.finite(schema.exclusiveMinimum)){
        if(value<=schema.exclusiveMinimum){
            throw argumentError(
                `${pathLabel} must be greater than ${schema.exclusiveMinimum}.`,
                'AI_TOOL_ARGUMENTS_INVALID'
            );
        }
    }
    if(is.number(schema.maximum)&&is.finite(schema.maximum)){
        if(schema.exclusiveMaximum===true?value>=schema.maximum:value>schema.maximum){
            throw argumentError(
                `${pathLabel} must be ${schema.exclusiveMaximum===true?'less than':'at most'} ${schema.maximum}.`,
                'AI_TOOL_ARGUMENTS_INVALID'
            );
        }
    }
    if(is.number(schema.exclusiveMaximum)&&is.finite(schema.exclusiveMaximum)){
        if(value>=schema.exclusiveMaximum){
            throw argumentError(
                `${pathLabel} must be less than ${schema.exclusiveMaximum}.`,
                'AI_TOOL_ARGUMENTS_INVALID'
            );
        }
    }
    if(is.number(schema.multipleOf)&&is.finite(schema.multipleOf)&&schema.multipleOf>0){
        const quotient=value/schema.multipleOf;
        if(Math.abs(quotient-Math.round(quotient))>1e-9){
            throw argumentError(
                `${pathLabel} must be a multiple of ${schema.multipleOf}.`,
                'AI_TOOL_ARGUMENTS_INVALID'
            );
        }
    }
}

function normalizeValueAgainstSchema(
    value,
    propSchema,
    pathLabel,
    isRequired,
    options={}
){
    const {
        stripOptionalNulls=true,
        stripNullableNulls=false,
        coerceStringArrays=true,
        stripEmptyOptionalStringArrays=true,
        strictRequired=true,
        strictBounds=true
    }=options;
    const effectiveSchema=pickSubSchema(value,propSchema);
    const nullable=schemaAllowsNull(propSchema);

    if(value===undefined||(value===null&&(stripNullableNulls||!nullable))){
        if(!isRequired){
            return OMITTED_ARGUMENT;
        }
        if(strictRequired){
            throw argumentError(
                `${pathLabel} is required.`,
                'AI_TOOL_ARGUMENTS_INVALID'
            );
        }
        return value;
    }

    if(value===null){
        return null;
    }

    const types=schemaTypes(propSchema);
    const acceptsString=types.includes('string');
    const acceptsArray=types.includes('array');
    const acceptsInteger=types.includes('integer');
    const acceptsNumber=types.includes('number');
    const acceptsBoolean=types.includes('boolean');
    const acceptsObject=types.includes('object');

    let normalized=value;
    if(!isRequired
        &&coerceStringArrays
        &&acceptsString
        &&!acceptsArray
        &&is.array(normalized)){
        if(!normalized.every(item=>is.string(item))){
            throw argumentError(
                `${pathLabel} must be a string or array of strings.`,
                'AI_TOOL_ARGUMENTS_INVALID'
            );
        }
        if(normalized.length===0
            &&(stripEmptyOptionalStringArrays
                ||(is.integer(effectiveSchema?.minLength)&&effectiveSchema.minLength>0))){
            return OMITTED_ARGUMENT;
        }
        normalized=normalized.join('\n');
    }

    if(types.length>0){
        const expectsNumericOnly=!types.some(
            type=>type!=='number'&&type!=='integer'&&type!=='null'
        );
        if(expectsNumericOnly&&(acceptsInteger||acceptsNumber)){
            if(strictBounds){
                validateNumericBounds(
                    normalized,
                    effectiveSchema??propSchema??{},
                    pathLabel,
                    acceptsInteger&&!acceptsNumber
                );
            }
        }else if(is.number(normalized)&&(acceptsInteger||acceptsNumber)&&strictBounds){
            const matchedNumSchema=pickSubSchema(normalized,propSchema);
            const matchedTypes=schemaTypes(matchedNumSchema);
            validateNumericBounds(
                normalized,
                matchedNumSchema??propSchema??{},
                pathLabel,
                matchedTypes.includes('integer')&&!matchedTypes.includes('number')
            );
        }else if(types.length===1){
            const expectedType=types[0];
            if(expectedType==='string'&&!is.string(normalized)){
                throw argumentError(
                    `${pathLabel} must be a string.`,
                    'AI_TOOL_ARGUMENTS_INVALID'
                );
            }
            if(expectedType==='boolean'&&!is.boolean(normalized)){
                throw argumentError(
                    `${pathLabel} must be a boolean.`,
                    'AI_TOOL_ARGUMENTS_INVALID'
                );
            }
            if(expectedType==='array'&&!is.array(normalized)){
                throw argumentError(
                    `${pathLabel} must be an array.`,
                    'AI_TOOL_ARGUMENTS_INVALID'
                );
            }
            if(expectedType==='object'&&!isPlainRecord(normalized)){
                throw argumentError(
                    `${pathLabel} must be a plain object.`,
                    'AI_TOOL_ARGUMENTS_INVALID'
                );
            }
        }else if(acceptsBoolean||acceptsObject||acceptsString||acceptsArray){
            const matchesAny=
                (acceptsString&&is.string(normalized))
                ||(acceptsBoolean&&is.boolean(normalized))
                ||(acceptsArray&&is.array(normalized))
                ||(acceptsObject&&isPlainRecord(normalized))
                ||(acceptsInteger&&is.number(normalized)&&is.integer(normalized)&&is.finite(normalized))
                ||(acceptsNumber&&is.number(normalized)&&is.finite(normalized));
            if(!matchesAny){
                throw argumentError(
                    `${pathLabel} must match one of the expected types (${types.join(', ')}).`,
                    'AI_TOOL_ARGUMENTS_INVALID'
                );
            }
        }
    }else if(is.number(normalized)&&strictBounds&&effectiveSchema){
        validateNumericBounds(normalized,effectiveSchema,pathLabel,false);
    }

    if(is.string(normalized)&&isPlainRecord(effectiveSchema)){
        if(is.integer(effectiveSchema.minLength)&&normalized.length<effectiveSchema.minLength){
            throw argumentError(
                `${pathLabel} must have length at least ${effectiveSchema.minLength}.`,
                'AI_TOOL_ARGUMENTS_INVALID'
            );
        }
        if(is.integer(effectiveSchema.maxLength)&&normalized.length>effectiveSchema.maxLength){
            throw argumentError(
                `${pathLabel} must have length at most ${effectiveSchema.maxLength}.`,
                'AI_TOOL_ARGUMENTS_INVALID'
            );
        }
    }

    if(is.array(effectiveSchema?.enum)&&!effectiveSchema.enum.includes(normalized)){
        throw argumentError(
            `${pathLabel} must match one of the allowed enum values.`,
            'AI_TOOL_ARGUMENTS_INVALID'
        );
    }

    if(isPlainRecord(normalized)&&isPlainRecord(effectiveSchema?.properties)){
        return normalizeObjectAgainstSchema(
            normalized,
            effectiveSchema,
            pathLabel,
            options
        );
    }

    if(is.array(normalized)&&isPlainRecord(effectiveSchema)){
        if(strictBounds
            &&is.integer(effectiveSchema.minItems)
            &&normalized.length<effectiveSchema.minItems){
            throw argumentError(
                `${pathLabel} must contain at least ${effectiveSchema.minItems} item(s).`,
                'AI_TOOL_ARGUMENTS_INVALID'
            );
        }
        if(strictBounds
            &&is.integer(effectiveSchema.maxItems)
            &&normalized.length>effectiveSchema.maxItems){
            throw argumentError(
                `${pathLabel} must contain at most ${effectiveSchema.maxItems} item(s).`,
                'AI_TOOL_ARGUMENTS_INVALID'
            );
        }
        if(isPlainRecord(effectiveSchema.items)){
            return normalized.map((item,itemIndex)=>normalizeValueAgainstSchema(
                item,
                effectiveSchema.items,
                `${pathLabel}[${itemIndex}]`,
                true,
                options
            ));
        }
    }

    return normalized;
}

function normalizeObjectAgainstSchema(value,schema,pathLabel,options={}){
    const parameters=extractParametersSchema(schema)??{};
    const properties=isPlainRecord(parameters.properties)
        ?parameters.properties
        :null;
    const requiredList=is.array(parameters.required)
        ?parameters.required
        :is.array(options.required)
            ?options.required
            :[];
    const requiredSet=new Set(requiredList);
    const strictRequired=options.strictRequired!==false;
    const stripOptionalNulls=options.stripOptionalNulls!==false;
    const result={};

    if(strictRequired){
        for(const requiredKey of requiredSet){
            if(!Object.hasOwn(value,requiredKey)||value[requiredKey]===undefined){
                throw argumentError(
                    `${pathLabel}.${requiredKey} is required.`,
                    'AI_TOOL_ARGUMENTS_INVALID'
                );
            }
            const propSchema=properties?.[requiredKey]??null;
            if(value[requiredKey]===null&&!schemaAllowsNull(propSchema)){
                throw argumentError(
                    `${pathLabel}.${requiredKey} is required.`,
                    'AI_TOOL_ARGUMENTS_INVALID'
                );
            }
        }
    }

    for(const key of Object.keys(value)){
        const rawValue=value[key];
        const isRequired=requiredSet.has(key);
        const propSchema=properties&&Object.hasOwn(properties,key)
            ?properties[key]
            :null;
        if(propSchema){
            const normalizedValue=normalizeValueAgainstSchema(
                rawValue,
                propSchema,
                `${pathLabel}.${key}`,
                isRequired,
                options
            );
            if(normalizedValue!==OMITTED_ARGUMENT){
                result[key]=normalizedValue;
            }
            continue;
        }
        if(!isRequired&&stripOptionalNulls&&(rawValue===undefined||rawValue===null)){
            continue;
        }
        if(isRequired&&strictRequired&&(rawValue===undefined||rawValue===null)){
            throw argumentError(
                `${pathLabel}.${key} is required.`,
                'AI_TOOL_ARGUMENTS_INVALID'
            );
        }
        result[key]=rawValue;
    }

    return result;
}

function normalizeToolArguments(value,schemaOrTool=null,options={}){
    if(!isPlainRecord(value)){
        throw argumentError(
            'Tool arguments must be a plain object.',
            'AI_TOOL_ARGUMENTS_INVALID'
        );
    }
    const name=is.string(options.name)&&options.name.trim()
        ?options.name.trim()
        :schemaOrTool?.function?.name??schemaOrTool?.name??'tool';
    return normalizeObjectAgainstSchema(
        value,
        schemaOrTool,
        `Tool ${name}`,
        options
    );
}

function parseArguments(value,name='',options={}){
    let toolName=name;
    let resolvedOptions=options;
    if(isPlainRecord(name)){
        resolvedOptions=name;
        toolName=is.string(resolvedOptions.name)?resolvedOptions.name:'';
    }else if(!isPlainRecord(resolvedOptions)){
        resolvedOptions={};
    }

    let parsed=value;
    if(is.string(parsed)){
        try{
            parsed=JSON.parse(parsed);
        }catch(error){
            arcaneLogging.warn(error);
            throw new Error(`Tool ${toolName} returned invalid JSON arguments.`);
        }
    }
    const prototype=parsed&&is.object(parsed)
        ?Object.getPrototypeOf(parsed)
        :undefined;
    if(
        !parsed
        ||!is.object(parsed)
        ||is.array(parsed)
        ||(prototype!==Object.prototype&&prototype!==null)
    ){
        throw argumentError(
            `Tool ${toolName} arguments must be a plain JSON object.`,
            'AI_TOOL_ARGUMENTS_INVALID'
        );
    }

    const schema=resolveToolSchema(toolName,resolvedOptions);
    const normalizeOption=resolvedOptions.normalize;
    const shouldNormalize=normalizeOption===false
        ?false
        :Boolean(schema||normalizeOption===true||isPlainRecord(normalizeOption));
    let result=parsed;
    if(shouldNormalize){
        const normalizeConfig={
            ...(isPlainRecord(normalizeOption)?normalizeOption:{}),
            ...(resolvedOptions.required!==undefined?{required:resolvedOptions.required}:{}),
            ...(resolvedOptions.stripOptionalNulls!==undefined
                ?{stripOptionalNulls:resolvedOptions.stripOptionalNulls}
                :{}),
            ...(resolvedOptions.coerceStringArrays!==undefined
                ?{coerceStringArrays:resolvedOptions.coerceStringArrays}
                :{}),
            ...(resolvedOptions.strictBounds!==undefined
                ?{strictBounds:resolvedOptions.strictBounds}
                :{}),
            ...(resolvedOptions.strictRequired!==undefined
                ?{strictRequired:resolvedOptions.strictRequired}
                :{}),
            name:toolName||'tool'
        };
        result=normalizeToolArguments(parsed,schema,normalizeConfig);
    }

    const strictMessageRequired=toolRequiresMessage(
        schema,
        resolvedOptions.requireMessage===true
    )&&(resolvedOptions.requireMessage!==false);
    if(strictMessageRequired
        &&(!is.string(result.message)||!result.message.trim())){
        const fallback=resolvedOptions.allowFallback===true
            ?resolveToolMessage(result,{...resolvedOptions,schema,name:toolName})
            :'';
        if(!fallback){
            throw argumentError(
                `Tool ${toolName} must provide a nonempty user-facing message in its arguments.`,
                'AI_TOOL_MESSAGE_REQUIRED'
            );
        }
    }

    return result;
}

parseArguments.normalize=normalizeToolArguments;
parseArguments.resolveMessage=resolveToolMessage;

function getResponseCalls(response={}){
    const calls=response?.choices?.[0]?.message?.tool_calls;

    if(!is.array(calls)||!calls.length){
        throw new Error('AI response did not contain a tool call.');
    }

    return calls;
}

function firstSiblingToolMessage(calls=[],excludeIndex=-1){
    for(let i=0;i<calls.length;i++){
        if(i===excludeIndex)continue;
        const message=resolveToolMessage(calls[i],{name:''});
        if(message){
            try{
                const raw=calls[i]?.function?.arguments;
                const parsed=is.string(raw)?JSON.parse(raw):raw;
                if(is.string(parsed?.message)&&parsed.message.trim()){
                    return parsed.message.trim();
                }
            }catch{
                // Ignore unparseable sibling call while looking for fallback message.
            }
        }
    }
    return '';
}

function dispatch(name='',argumentsValue='',handlers={},options={},context={}){
    if(!is.function(handlers[name])){
        throw new Error(`No handler is registered for tool ${name}.`);
    }

    const schema=resolveToolSchema(name,options);
    const parsed=parseArguments(argumentsValue,name,{
        ...options,
        ...(schema?{schema}:{}),
        ...(context.siblingMessage?{siblingMessage:context.siblingMessage}:{})
    });
    const resolvedMessage=resolveToolMessage(parsed,{
        ...options,
        ...context,
        schema,
        name
    });

    return handlers[name](parsed,{
        name,
        message:resolvedMessage,
        choiceContent:context.choiceContent??'',
        call:context.call??null,
        index:context.index??0
    });
}

async function handleResponse(response={},handlers={},options={}){
    const calls=getResponseCalls(response);
    const choiceContent=extractTextContent(response?.choices?.[0]?.message?.content);
    const results=[];

    for(let i=0;i<calls.length;i++){
        const toolCall=calls[i]?.function;

        if(!toolCall?.name){
            throw new Error('AI response contained an invalid tool call.');
        }

        const siblingMessage=firstSiblingToolMessage(calls,i);
        results.push(
            await dispatch(
                toolCall.name,
                toolCall.arguments,
                handlers,
                options,
                {
                    call:calls[i],
                    index:i,
                    choiceContent,
                    siblingMessage
                }
            )
        );
    }

    return results.length===1
        ?results[0]
        :results;
}

async function handleStreamedCalls(calls={},handlers={},options={}){
    if(!calls||!is.object(calls)||is.array(calls)){
        throw new Error('Streamed tool calls must be an object.');
    }

    const names=Object.keys(calls);

    return Promise.allSettled(
        names.map(
            (name,index)=>Promise.resolve().then(
                ()=>dispatch(name,calls[name],handlers,options,{index})
            )
        )
    );
}

export {
    handleResponse,
    handleStreamedCalls,
    parseArguments
};
