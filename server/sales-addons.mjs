export function suggestAddOn({ card, catalog, sources = [] }) {
  if (card?.status !== 'succeeded' || !catalog?.byId) return null;
  const purchased = card.snapshot?.items || [];
  const inOrder = new Set(purchased.map(({ id }) => id));
  let firstWithoutCost = null;
  let best = null;
  let bestContribution = 0;

  for (const { id: forItemId, quantity } of purchased) {
    if (!Number.isSafeInteger(quantity) || quantity <= 0) continue;
    const main = catalog.byId.get(forItemId);
    for (const { id: itemId, benefit, source } of main?.addOns || []) {
      const item = catalog.byId.get(itemId);
      if (!item?.available || inOrder.has(itemId) || (source &&
          !sources.some(({ name, excerpt }) => name === source && excerpt.includes(benefit)))) continue;

      const proposal = { itemId, forItemId, name: item.name, unitMinor: item.unitMinor, currency: item.currency,
        benefit, source: source || catalog.source };
      if (item.unitCostMinor === undefined) {
        firstWithoutCost ??= proposal;
      } else {
        const contribution = item.unitMinor - item.unitCostMinor;
        if (contribution > bestContribution) {
          best = proposal;
          bestContribution = contribution;
        }
      }
    }
  }
  return best ?? firstWithoutCost;
}
