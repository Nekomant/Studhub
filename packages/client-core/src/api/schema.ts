// Файл создан командой `pnpm gen:client` из apps/api/openapi.json. Не правьте его руками.
export interface paths {
    "/healthz": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Сервис работает, БД доступна */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            status: "ok";
                            /** @enum {string} */
                            db: "ok";
                        };
                    };
                };
                /** @description БД недоступна */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/workspaces/{wid}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    wid: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Настройки кабинета */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            name: string;
                            /** @enum {string} */
                            defaultCurrency: "RUB" | "KZT" | "USD";
                            /** @description Сохранённая зона кабинета. В старых кабинетах возможно смещение UTC */
                            defaultTimezone: string;
                            lateCancelWindowHours: number;
                            lateCancelChargePct: number;
                            noShowChargePct: number;
                            /** Format: uuid */
                            id: string;
                            plan: string;
                            storage: {
                                usedBytes: number;
                                limitBytes: number;
                            };
                        };
                    };
                };
                /** @description Требуется вход */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Требуется согласие или недопустимый Origin */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Кабинет не найден */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    wid: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        name?: string;
                        /** @enum {string} */
                        defaultCurrency?: "RUB" | "KZT" | "USD";
                        /** @description Идентификатор зоны или ссылка IANA */
                        defaultTimezone?: string;
                        lateCancelWindowHours?: number;
                        lateCancelChargePct?: number;
                        noShowChargePct?: number;
                    };
                };
            };
            responses: {
                /** @description Настройки кабинета */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            name: string;
                            /** @enum {string} */
                            defaultCurrency: "RUB" | "KZT" | "USD";
                            /** @description Сохранённая зона кабинета. В старых кабинетах возможно смещение UTC */
                            defaultTimezone: string;
                            lateCancelWindowHours: number;
                            lateCancelChargePct: number;
                            noShowChargePct: number;
                            /** Format: uuid */
                            id: string;
                            plan: string;
                            storage: {
                                usedBytes: number;
                                limitBytes: number;
                            };
                        };
                    };
                };
                /** @description Неверный формат запроса */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Требуется вход */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Требуется согласие или недопустимый Origin */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Кабинет не найден */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Ошибка в полях кабинета */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
            };
        };
        trace?: never;
    };
    "/api/v1/workspaces/{wid}/students": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    status?: "active" | "archived";
                };
                header?: never;
                path: {
                    wid: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Ученики */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            items: components["schemas"]["StudentRow"][];
                            nextCursor: null;
                        };
                    };
                };
                /** @description Требуется вход */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Требуется согласие или недопустимый Origin */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Запись не найдена */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Ошибка в полях */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
            };
        };
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    wid: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["CreateStudent"];
                };
            };
            responses: {
                /** @description Ученик создан */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            student: components["schemas"]["Student"];
                            warnings: string[];
                        };
                    };
                };
                /** @description Некорректный JSON */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Требуется вход */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Требуется согласие или недопустимый Origin */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Запись не найдена */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Достигнут лимит учеников */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Ошибка в полях */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/workspaces/{wid}/students/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    wid: string;
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Карточка ученика */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Student"];
                    };
                };
                /** @description Требуется вход */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Требуется согласие или недопустимый Origin */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Запись не найдена */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    wid: string;
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["UpdateStudent"];
                };
            };
            responses: {
                /** @description Карточка ученика */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Student"];
                    };
                };
                /** @description Некорректный JSON */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Требуется вход */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Требуется согласие или недопустимый Origin */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Запись не найдена */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Ошибка в полях */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
            };
        };
        trace?: never;
    };
    "/api/v1/workspaces/{wid}/students/{id}/goals": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    wid: string;
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Цели */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            items: components["schemas"]["Goal"][];
                            nextCursor: null;
                        };
                    };
                };
                /** @description Требуется вход */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Требуется согласие или недопустимый Origin */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Запись не найдена */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
            };
        };
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    wid: string;
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        text: string;
                    };
                };
            };
            responses: {
                /** @description Цель */
                201: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Goal"];
                    };
                };
                /** @description Некорректный JSON */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Требуется вход */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Требуется согласие или недопустимый Origin */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Запись не найдена */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Ошибка в полях */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/workspaces/{wid}/students/{id}/goals/{goalId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    wid: string;
                    id: string;
                    goalId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Цель удалена */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description Требуется вход */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Требуется согласие или недопустимый Origin */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Запись не найдена */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
            };
        };
        options?: never;
        head?: never;
        patch: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    wid: string;
                    id: string;
                    goalId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        text?: string;
                        done?: boolean;
                        position?: number;
                    };
                };
            };
            responses: {
                /** @description Цель */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": components["schemas"]["Goal"];
                    };
                };
                /** @description Некорректный JSON */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Требуется вход */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Требуется согласие или недопустимый Origin */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Запись не найдена */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Ошибка в полях */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
            };
        };
        trace?: never;
    };
    "/api/v1/me": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Профиль пользователя и его кабинеты */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            id: string;
                            displayName: string;
                            avatarUrl: string | null;
                            timezone: string;
                            consentsRequired: {
                                /** @enum {string} */
                                kind: "pd_processing" | "terms";
                                version: string;
                                url: string;
                            }[];
                            workspaces: {
                                /** Format: uuid */
                                id: string;
                                name: string;
                                role: string;
                            }[];
                        };
                    };
                };
                /** @description Требуется вход */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        displayName?: string;
                        /** @description Идентификатор зоны или ссылка IANA */
                        timezone?: string;
                    };
                };
            };
            responses: {
                /** @description Профиль обновлён */
                204: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content?: never;
                };
                /** @description Неверный формат запроса */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Требуется вход */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Недопустимый Origin */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Ошибка в полях профиля */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
            };
        };
        trace?: never;
    };
    "/api/v1/me/avatar": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Аватар текущего пользователя */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "image/png": string;
                        "image/jpeg": string;
                        "image/webp": string;
                    };
                };
                /** @description Требуется вход */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Фото отсутствует или недоступно */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/me/consents": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        consents: {
                            /** @enum {string} */
                            kind: "pd_processing" | "terms";
                            version: string;
                        }[];
                        /** @description Идентификатор зоны или ссылка IANA */
                        timezone: string;
                    };
                };
            };
            responses: {
                /** @description Кабинет владельца */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            workspaceId: string;
                        };
                    };
                };
                /** @description Неверный формат запроса */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Требуется вход */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Недопустимый Origin */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
                /** @description Не хватает согласий (consent_incomplete) или версия устарела (consent_version_outdated) */
                422: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/problem+json": {
                            type: string;
                            title: string;
                            status: number;
                            code: string;
                            details?: {
                                path: string;
                                message: string;
                            }[];
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/auth/logout": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["logout"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/auth/logout-all": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["logoutAll"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/auth/yandex/start": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["startYandexLogin"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/auth/vk/start": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["startVkLogin"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/auth/yandex/callback": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["finishYandexLogin"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/v1/auth/vk/callback": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["finishVkLogin"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        StudentRow: {
            /** Format: uuid */
            id: string;
            name: string;
            /** @enum {string} */
            status: "active" | "archived";
            /** @enum {string|null} */
            level: "A1" | "A2" | "B1" | "B2" | "C1" | "C2" | null;
        };
        Student: {
            name: string;
            timezone: string;
            telegramUsername: string | null;
            phone: string | null;
            whatsappPhone: string | null;
            meetingPlace: string | null;
            exam: string | null;
            about: string | null;
            /** @enum {string|null} */
            level: "A1" | "A2" | "B1" | "B2" | "C1" | "C2" | null;
            /** Format: date */
            examDeadline: string | null;
            cancellationPolicy: {
                lateCancelWindowHours: number;
                lateCancelChargePct: number;
                noShowChargePct: number;
            } | null;
            /** Format: uuid */
            id: string;
            /** @enum {string} */
            status: "active" | "archived";
            /** Format: date-time */
            archivedAt: string | null;
            price: {
                amountMinor: number;
                /** @enum {string} */
                currency: "RUB" | "KZT" | "USD";
                /** Format: date */
                validFrom: string;
            };
            effectiveCancellationPolicy: {
                lateCancelWindowHours: number;
                lateCancelChargePct: number;
                noShowChargePct: number;
            };
            goals: components["schemas"]["Goal"][];
        };
        Goal: {
            /** Format: uuid */
            id: string;
            text: string;
            position: number;
            /** Format: date-time */
            doneAt: string | null;
        };
        CreateStudent: {
            name: string;
            /** @description Идентификатор зоны или ссылка IANA */
            timezone?: string;
            telegramUsername?: string | null;
            phone?: string | null;
            whatsappPhone?: string | null;
            meetingPlace?: string | null;
            exam?: string | null;
            about?: string | null;
            /** @enum {string|null} */
            level?: "A1" | "A2" | "B1" | "B2" | "C1" | "C2" | null;
            /** Format: date */
            examDeadline?: string | null;
            cancellationPolicy?: {
                lateCancelWindowHours: number;
                lateCancelChargePct: number;
                noShowChargePct: number;
            } | null;
            price: {
                amountMinor: number;
                /** @enum {string} */
                currency?: "RUB" | "KZT" | "USD";
            };
            goals?: string[];
        };
        UpdateStudent: {
            name?: string;
            /** @description Идентификатор зоны или ссылка IANA */
            timezone?: string;
            telegramUsername?: string | null;
            phone?: string | null;
            whatsappPhone?: string | null;
            meetingPlace?: string | null;
            exam?: string | null;
            about?: string | null;
            /** @enum {string|null} */
            level?: "A1" | "A2" | "B1" | "B2" | "C1" | "C2" | null;
            /** Format: date */
            examDeadline?: string | null;
            cancellationPolicy?: {
                lateCancelWindowHours: number;
                lateCancelChargePct: number;
                noShowChargePct: number;
            } | null;
        };
    };
    responses: never;
    parameters: never;
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
    logout: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Сессия завершена */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Требуется вход */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/problem+json": {
                        type: string;
                        title: string;
                        status: number;
                        code: string;
                        details?: {
                            path: string;
                            message: string;
                        }[];
                    };
                };
            };
            /** @description Недопустимый Origin */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/problem+json": {
                        type: string;
                        title: string;
                        status: number;
                        code: string;
                        details?: {
                            path: string;
                            message: string;
                        }[];
                    };
                };
            };
        };
    };
    logoutAll: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Все сессии пользователя завершены */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Требуется вход */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/problem+json": {
                        type: string;
                        title: string;
                        status: number;
                        code: string;
                        details?: {
                            path: string;
                            message: string;
                        }[];
                    };
                };
            };
            /** @description Недопустимый Origin */
            403: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/problem+json": {
                        type: string;
                        title: string;
                        status: number;
                        code: string;
                        details?: {
                            path: string;
                            message: string;
                        }[];
                    };
                };
            };
        };
    };
    startYandexLogin: {
        parameters: {
            query?: {
                returnTo?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Переход к Яндекс ID или обратно в приложение */
            302: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Слишком много запросов */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/problem+json": {
                        type: string;
                        title: string;
                        status: number;
                        code: string;
                        details?: {
                            path: string;
                            message: string;
                        }[];
                    };
                };
            };
        };
    };
    startVkLogin: {
        parameters: {
            query?: {
                returnTo?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Переход к VK ID или обратно в приложение */
            302: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Слишком много запросов */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/problem+json": {
                        type: string;
                        title: string;
                        status: number;
                        code: string;
                        details?: {
                            path: string;
                            message: string;
                        }[];
                    };
                };
            };
        };
    };
    finishYandexLogin: {
        parameters: {
            query?: {
                state?: string;
                code?: string;
                error?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Переход к Яндекс ID или обратно в приложение */
            302: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Слишком много запросов */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/problem+json": {
                        type: string;
                        title: string;
                        status: number;
                        code: string;
                        details?: {
                            path: string;
                            message: string;
                        }[];
                    };
                };
            };
        };
    };
    finishVkLogin: {
        parameters: {
            query?: {
                state?: string;
                code?: string;
                error?: string;
                device_id?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Переход к VK ID или обратно в приложение */
            302: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Слишком много запросов */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/problem+json": {
                        type: string;
                        title: string;
                        status: number;
                        code: string;
                        details?: {
                            path: string;
                            message: string;
                        }[];
                    };
                };
            };
        };
    };
}
