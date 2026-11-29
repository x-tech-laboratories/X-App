// One table of method names serves the Electron preload, the main process and a web page's calls to its server alike.
export function define_bridge(api_name, method_names) {
    const channel = (method) => `${api_name}:${method}`;
    const is_method = (method) => method_names.includes(method);
    function client_through(call) {
        return Object.fromEntries(method_names.map((method) => [method, (...args) => call(method, args)]));
    }
    async function dispatch(implementation, method, args) {
        if (!is_method(method))
            throw new Error(`${api_name} has no method ${method}`);
        const answer = implementation[method];
        return answer.apply(implementation, args);
    }
    const ipc_client = (ipc_renderer, options = {}) => {
        const invoke = options.envelopes ? unwrapping_invoker(ipc_renderer) : clean_invoker(ipc_renderer);
        return client_through((method, args) => invoke.invoke(channel(method), ...args));
    };
    return {
        api_name,
        method_names,
        channel,
        dispatch,
        ipc_client,
        expose: (context_bridge, ipc_renderer, options) => {
            context_bridge.exposeInMainWorld(api_name, ipc_client(ipc_renderer, options));
        },
        handle: (ipc_main, implementation, options = {}) => {
            for (const method of method_names) {
                ipc_main.handle(channel(method), (event, ...args) => {
                    const answer = () => {
                        if (options.trusted && !options.trusted((event ?? {})))
                            throw new Error("Untrusted sender.");
                        return dispatch(implementation, method, args);
                    };
                    return options.envelopes ? to_envelope(answer) : answer();
                });
            }
            return () => { for (const method of method_names)
                ipc_main.removeHandler(channel(method)); };
        },
        web_rpc: client_through,
    };
}
// ── Envelopes and errors ─────────────────────────────────────────────────────
// Runs the work and puts its result or its failure's words in an envelope.
export async function to_envelope(work) {
    try {
        return { ok: true, result: await work() };
    }
    catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}
const REMOTE_ERROR_PREFIX = /^Error invoking remote method '[^']*': (?:\w*Error: )?/;
// Electron reports a rejected handler as "Error invoking remote method 'x': Error: words", which the page shows as the words alone.
export function clean_error_message(message) {
    return message.replace(REMOTE_ERROR_PREFIX, "");
}
// An ipcRenderer whose rejections carry clean messages.
export function clean_invoker(ipc_renderer) {
    return {
        invoke: async (channel, ...args) => {
            try {
                return await ipc_renderer.invoke(channel, ...args);
            }
            catch (error) {
                if (error instanceof Error)
                    throw new Error(clean_error_message(error.message));
                throw error;
            }
        },
    };
}
// An ipcRenderer that opens envelope replies, throwing a failure as an Error with its message.
export function unwrapping_invoker(ipc_renderer) {
    return {
        invoke: async (channel, ...args) => {
            const envelope = (await ipc_renderer.invoke(channel, ...args));
            if (!envelope.ok)
                throw new Error(envelope.error);
            return envelope.result;
        },
    };
}
// ── Cloning ──────────────────────────────────────────────────────────────────
// A value that survives structured clone passes as it is, and anything else, such as a Proxy, crosses as plain JSON.
export function to_cloneable(value) {
    if (value === null || typeof value !== "object")
        return value;
    try {
        structuredClone(value);
        return value;
    }
    catch {
        return JSON.parse(JSON.stringify(value));
    }
}
// The same client with every argument made cloneable first, since Electron clones arguments before the preload sees them.
export function with_cloneable_arguments(client) {
    const wrapped = {};
    for (const [name, method] of Object.entries(client)) {
        wrapped[name] = (...args) => method(...args.map(to_cloneable));
    }
    return wrapped;
}
