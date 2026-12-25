import { env } from '../config/env.js';
import {
  getOrderStatusTool,
  getDispatchTimelineTool,
  getRiderLocationTool,
  classifyDelayReason,
} from './supportTools.js';

async function generateGeminiGroundedAnswer({ question, toolOutputs }) {
  if (!env.GEMINI_API_KEY) return null;

  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${env.GEMINI_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: {
            parts: [
              {
                text: 'You are Tomato Live support. Answer ONLY from the verified tool outputs provided below. Never invent or guess an order status, ETA, or rider location. Be concise and helpful.',
              },
            ],
          },
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: `Customer question: "${question}"\n\nVerified Tool Outputs:\n${JSON.stringify(toolOutputs, null, 2)}`,
                },
              ],
            },
          ],
          generationConfig: { temperature: 0.1, maxOutputTokens: 250 },
        }),
      }
    );

    if (!resp.ok) return null;
    const json = await resp.json();
    const text = json?.candidates?.[0]?.content?.parts?.[0]?.text;
    return text ? text.trim() : null;
  } catch {
    return null;
  }
}

export function buildDeterministicAnswer({ orderData, riderData, delayClassification }) {
  const status = orderData.status;

  if (status === 'PLACED') {
    return `Your order is currently PLACED (payment status: ${orderData.paymentStatus}). ${delayClassification.details}.`;
  }
  if (status === 'ACCEPTED') {
    return `Your order is ACCEPTED and the restaurant is preparing it. ${delayClassification.details}.`;
  }
  if (status === 'READY') {
    if (!orderData.riderId) {
      return `Your order is READY at the restaurant and we are assigning a nearby rider. ${delayClassification.details}.`;
    }
    const etaText = riderData?.eta ? ` Estimated arrival at restaurant: ~${riderData.eta.etaMinutes} min.` : '';
    return `Your order is READY and assigned to rider ${orderData.riderId}.${etaText} ${delayClassification.details}.`;
  }
  if (status === 'PICKED_UP') {
    const etaText = riderData?.eta
      ? ` Estimated delivery in ~${riderData.eta.etaMinutes} min (${riderData.eta.distanceKm} km away).`
      : '';
    return `Your order is PICKED_UP and on the way to you.${etaText}`;
  }
  if (status === 'DELIVERED') {
    return `Your order has been DELIVERED.`;
  }
  if (status === 'CANCELLED') {
    return `Your order was CANCELLED. Reason: ${orderData.cancelReason || 'Not specified'}.`;
  }

  return `Your order status is ${status}.`;
}

export async function answerSupportQuestion({ orderId, question, deps = {} }) {
  const fetchOrder = deps.getOrderStatusTool || getOrderStatusTool;
  const fetchDispatch = deps.getDispatchTimelineTool || getDispatchTimelineTool;
  const fetchRider = deps.getRiderLocationTool || getRiderLocationTool;

  const toolCalls = [];

  const orderData = await fetchOrder({ orderId });
  toolCalls.push({ tool: 'getOrderStatus', args: { orderId }, result: orderData });

  if (!orderData.found) {
    return {
      found: false,
      grounded: true,
      orderId,
      status: null,
      delayClassification: null,
      toolCalls,
      answer: `Order ${orderId} was not found in our system.`,
    };
  }

  const dispatchData = await fetchDispatch({ orderId });
  toolCalls.push({ tool: 'getDispatchTimeline', args: { orderId }, result: dispatchData });

  const riderData = await fetchRider({ riderId: orderData.riderId, order: orderData });
  toolCalls.push({
    tool: 'getRiderLocation',
    args: { riderId: orderData.riderId },
    result: riderData,
  });

  const delayClassification = classifyDelayReason({ orderData, dispatchData, riderData });
  toolCalls.push({
    tool: 'classifyDelayReason',
    args: { orderId },
    result: delayClassification,
  });

  const llmAnswer = await generateGeminiGroundedAnswer({
    question,
    toolOutputs: { orderData, dispatchData, riderData, delayClassification },
  });

  const answer =
    llmAnswer || buildDeterministicAnswer({ orderData, riderData, delayClassification });

  return {
    found: true,
    grounded: true,
    orderId,
    status: orderData.status,
    delayClassification,
    toolCalls,
    answer,
  };
}
