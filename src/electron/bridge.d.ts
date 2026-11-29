export interface IpcMainLike {
    handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
    removeHandler(channel: string): void;
}
export interface IpcMainEventLike {
    senderFrame?: {
        url: string;
    } | null;
}
export interface IpcRendererLike {
    invoke(channel: string, ...args: unknown[]): Promise<unknown>;
}
export interface ContextBridgeLike {
    exposeInMainWorld(api_key: string, api: unknown): void;
}
type AnyMethod = (...args: never[]) => unknown;
export type Client<Methods extends Record<keyof Methods, AnyMethod>> = {
    [Name in keyof Methods]: (...args: Parameters<Methods[Name]>) => Promise<Awaited<ReturnType<Methods[Name]>>>;
};
export type Implementation<Methods extends Record<keyof Methods, AnyMethod>> = {
    [Name in keyof Methods]: (...args: Parameters<Methods[Name]>) => Awaited<ReturnType<Methods[Name]>> | Promise<Awaited<ReturnType<Methods[Name]>>>;
};
export type CallRemote = (method: string, args: unknown[]) => Promise<unknown>;
export type Envelope<Result = unknown> = {
    ok: true;
    result: Result;
} | {
    ok: false;
    error: string;
};
export interface HandleOptions {
    trusted?: (event: IpcMainEventLike) => boolean;
    envelopes?: boolean;
}
export interface ClientOptions {
    envelopes?: boolean;
}
export interface Bridge<Methods extends Record<keyof Methods, AnyMethod>> {
    api_name: string;
    method_names: readonly (keyof Methods & string)[];
    channel: (method: keyof Methods & string) => string;
    expose: (context_bridge: ContextBridgeLike, ipc_renderer: IpcRendererLike, options?: ClientOptions) => void;
    ipc_client: (ipc_renderer: IpcRendererLike, options?: ClientOptions) => Client<Methods>;
    handle: (ipc_main: IpcMainLike, implementation: Implementation<Methods>, options?: HandleOptions) => () => void;
    web_rpc: (call_remote: CallRemote) => Client<Methods>;
    dispatch: (implementation: Implementation<Methods>, method: string, args: unknown[]) => Promise<unknown>;
}
export declare function define_bridge<Methods extends Record<keyof Methods, AnyMethod>>(api_name: string, method_names: readonly (keyof Methods & string)[]): Bridge<Methods>;
export declare function to_envelope<Result>(work: () => Result | Promise<Result>): Promise<Envelope<Awaited<Result>>>;
export declare function clean_error_message(message: string): string;
export declare function clean_invoker(ipc_renderer: IpcRendererLike): IpcRendererLike;
export declare function unwrapping_invoker(ipc_renderer: IpcRendererLike): IpcRendererLike;
export declare function to_cloneable(value: unknown): unknown;
export declare function with_cloneable_arguments<Methods extends Record<keyof Methods, AnyMethod>>(client: Client<Methods>): Client<Methods>;
export {};
