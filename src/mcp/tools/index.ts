import * as z from 'zod';
import type { ToolDefinition } from '../registry.js';
import { defineTool, textResult, ToolInputError } from '../registry.js';
import { comparableSales, energyRating, estimateValueTool, findPlace, marketPrices, propertyRisks, purchaseBudget, rentControl } from './market.js';
import { addListing, analyzeListing, getListing, listListings, listSearches, saveSearch, searchLinks, updateListing } from './buy.js';
import { alertsStatus, browserTasks, completeBrowserTask, draftMessageTool, findSellerLeads, ingestAlert, planVisits, saveProfile, subletPotential, subletRulesTool } from './deals.js';
import { checkAdTool, getProperty, listLeads, logLead, prepareAd, recordAd, saveProperty } from './sell.js';

export const deleteRecord = defineTool({
  name: 'delete_record',
  title: 'Delete a record',
  description: 'Deletes a saved search, a tracked listing, a property (with its ads and leads) or a lead, by number. Cannot be undone: confirm with the user first.',
  inputSchema: {
    kind: z.enum(['search', 'listing', 'property', 'lead']),
    id: z.number().int().min(1),
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  async handler({ kind, id }, ctx) {
    const r = ctx.records;
    const done = kind === 'search' ? r.deleteSearch(id) : kind === 'listing' ? r.deleteListing(id) : kind === 'property' ? r.deleteProperty(id) : r.deleteLead(id);
    if (!done) throw new ToolInputError(`Rien à supprimer : aucun ${kind} n° ${id}.`);
    return textResult(`Supprimé : ${kind} n° ${id}.`);
  },
});

export const allTools = [
  // Market and open data
  findPlace,
  marketPrices,
  comparableSales,
  estimateValueTool,
  energyRating,
  propertyRisks,
  rentControl,
  purchaseBudget,
  // Buy side
  saveSearch,
  listSearches,
  searchLinks,
  addListing,
  listListings,
  getListing,
  updateListing,
  analyzeListing,
  // Sell side
  saveProperty,
  getProperty,
  prepareAd,
  checkAdTool,
  recordAd,
  logLead,
  listLeads,
  planVisits,
  // Deal flow: alerts, short-let margin, messages, seller leads
  subletPotential,
  subletRulesTool,
  browserTasks,
  completeBrowserTask,
  ingestAlert,
  alertsStatus,
  saveProfile,
  draftMessageTool,
  findSellerLeads,
  deleteRecord,
] as unknown as ToolDefinition[];
