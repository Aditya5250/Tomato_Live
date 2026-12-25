import { haversineDistanceKm } from '../utils/geo.js';

export function computeZoneSurgeMultiplier({ readyOrdersCount, availableRidersCount }) {
  const ratio = readyOrdersCount / Math.max(availableRidersCount, 1);
  if (ratio >= 4.0) return 2.0;
  if (ratio >= 2.5) return 1.5;
  if (ratio >= 1.5) return 1.25;
  return 1.0;
}

/**
 * Scores a candidate rider for an order, rewarding 2-order route batching
 * when the rider already has 1 active order along a compatible route.
 * Lower score is better.
 */
export function scoreRiderCandidate({
  candidate,
  orderRestaurant,
  orderDelivery,
  activeOrderForRider = null,
  surgeMultiplier = 1.0,
}) {
  let score = candidate.distanceKm;
  let batched = false;

  if (
    candidate.activeOrders === 1 &&
    candidate.capacity >= 2 &&
    activeOrderForRider
  ) {
    const pickupGapKm = haversineDistanceKm(
      activeOrderForRider.restaurantLocation.lat,
      activeOrderForRider.restaurantLocation.lng,
      orderRestaurant.lat,
      orderRestaurant.lng
    );
    const dropGapKm = haversineDistanceKm(
      activeOrderForRider.deliveryLocation.lat,
      activeOrderForRider.deliveryLocation.lng,
      orderDelivery.lat,
      orderDelivery.lng
    );

    if (pickupGapKm <= 1.5 && dropGapKm <= 3.0) {
      // Aligned route: reward batching, amplified during surge
      const batchBonus = surgeMultiplier >= 1.5 ? 2.0 : 1.5;
      score = Math.max(0.05, score - batchBonus);
      batched = true;
    } else if (dropGapKm > 5.0) {
      // Unaligned route: penalize detour
      score += 3.0;
    }
  }

  return {
    ...candidate,
    score: Math.round(score * 1000) / 1000,
    batched,
  };
}

export function selectBestRider({
  candidates,
  triedRiderIds,
  orderRestaurant,
  orderDelivery,
  activeOrdersByRider = new Map(),
  surgeMultiplier = 1.0,
}) {
  const eligible = candidates.filter((c) => !triedRiderIds.has(c.riderId));
  if (eligible.length === 0) return null;

  const scored = eligible.map((candidate) =>
    scoreRiderCandidate({
      candidate,
      orderRestaurant,
      orderDelivery,
      activeOrderForRider: activeOrdersByRider.get(candidate.riderId) || null,
      surgeMultiplier,
    })
  );

  scored.sort((a, b) => a.score - b.score);
  return scored[0];
}
