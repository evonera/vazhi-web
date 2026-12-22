/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as acceptedRecommendationOrder from "../acceptedRecommendationOrder.js";
import type * as accountDeletion from "../accountDeletion.js";
import type * as ai from "../ai.js";
import type * as aiProviderPolicy from "../aiProviderPolicy.js";
import type * as aiRequestValidation from "../aiRequestValidation.js";
import type * as aiResponseValidation from "../aiResponseValidation.js";
import type * as appleCredentials from "../appleCredentials.js";
import type * as appleTokenRevocation from "../appleTokenRevocation.js";
import type * as askProjections from "../askProjections.js";
import type * as authClient from "../authClient.js";
import type * as betterAuth_auth from "../betterAuth/auth.js";
import type * as betterAuth_configuration from "../betterAuth/configuration.js";
import type * as contentFilter from "../contentFilter.js";
import type * as crons from "../crons.js";
import type * as googleBudget from "../googleBudget.js";
import type * as http from "../http.js";
import type * as imports from "../imports.js";
import type * as journal from "../journal.js";
import type * as listings from "../listings.js";
import type * as mapsValidation from "../mapsValidation.js";
import type * as moderationAuth from "../moderationAuth.js";
import type * as moderationPagination from "../moderationPagination.js";
import type * as moderationPolicy from "../moderationPolicy.js";
import type * as nativeAuth from "../nativeAuth.js";
import type * as nativeAuthHTTP from "../nativeAuthHTTP.js";
import type * as operations from "../operations.js";
import type * as pathRouting from "../pathRouting.js";
import type * as placeLimits from "../placeLimits.js";
import type * as places from "../places.js";
import type * as privatePlaces from "../privatePlaces.js";
import type * as privatePlacesValidation from "../privatePlacesValidation.js";
import type * as profiles from "../profiles.js";
import type * as publicGuideSanitization from "../publicGuideSanitization.js";
import type * as publicReportReceipt from "../publicReportReceipt.js";
import type * as rateLimitKey from "../rateLimitKey.js";
import type * as requests from "../requests.js";
import type * as routeResponseValidation from "../routeResponseValidation.js";
import type * as routes from "../routes.js";
import type * as sync from "../sync.js";
import type * as syncValidation from "../syncValidation.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  acceptedRecommendationOrder: typeof acceptedRecommendationOrder;
  accountDeletion: typeof accountDeletion;
  ai: typeof ai;
  aiProviderPolicy: typeof aiProviderPolicy;
  aiRequestValidation: typeof aiRequestValidation;
  aiResponseValidation: typeof aiResponseValidation;
  appleCredentials: typeof appleCredentials;
  appleTokenRevocation: typeof appleTokenRevocation;
  askProjections: typeof askProjections;
  authClient: typeof authClient;
  "betterAuth/auth": typeof betterAuth_auth;
  "betterAuth/configuration": typeof betterAuth_configuration;
  contentFilter: typeof contentFilter;
  crons: typeof crons;
  googleBudget: typeof googleBudget;
  http: typeof http;
  imports: typeof imports;
  journal: typeof journal;
  listings: typeof listings;
  mapsValidation: typeof mapsValidation;
  moderationAuth: typeof moderationAuth;
  moderationPagination: typeof moderationPagination;
  moderationPolicy: typeof moderationPolicy;
  nativeAuth: typeof nativeAuth;
  nativeAuthHTTP: typeof nativeAuthHTTP;
  operations: typeof operations;
  pathRouting: typeof pathRouting;
  placeLimits: typeof placeLimits;
  places: typeof places;
  privatePlaces: typeof privatePlaces;
  privatePlacesValidation: typeof privatePlacesValidation;
  profiles: typeof profiles;
  publicGuideSanitization: typeof publicGuideSanitization;
  publicReportReceipt: typeof publicReportReceipt;
  rateLimitKey: typeof rateLimitKey;
  requests: typeof requests;
  routeResponseValidation: typeof routeResponseValidation;
  routes: typeof routes;
  sync: typeof sync;
  syncValidation: typeof syncValidation;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  betterAuth: import("@convex-dev/better-auth/_generated/component.js").ComponentApi<"betterAuth">;
  rateLimiter: import("@convex-dev/rate-limiter/_generated/component.js").ComponentApi<"rateLimiter">;
};
