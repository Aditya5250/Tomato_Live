export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'Tomato Live API',
    version: '1.0.0',
    description:
      'Order dispatch, high-frequency rider location ingestion, concurrent offer assignment, realtime SSE tracking, payment webhooks, and grounded AI support.',
  },
  servers: [{ url: 'http://localhost:3000', description: 'Local server' }],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
    },
    schemas: {
      ErrorResponse: {
        type: 'object',
        properties: {
          error: {
            type: 'object',
            properties: {
              code: { type: 'string' },
              message: { type: 'string' },
              details: { nullable: true },
            },
          },
        },
      },
    },
  },
  paths: {
    '/health': {
      get: {
        summary: 'Health check',
        tags: ['System'],
        responses: {
          200: { description: 'Service healthy' },
          503: { description: 'Degraded dependencies' },
        },
      },
    },
    '/api/auth/register': {
      post: {
        summary: 'Register user (customer, restaurant, rider, admin)',
        tags: ['Auth'],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'email', 'password', 'role'],
                properties: {
                  name: { type: 'string' },
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string', minLength: 6 },
                  role: { type: 'string', enum: ['customer', 'restaurant', 'rider', 'admin'] },
                  capacity: { type: 'integer', default: 2 },
                  location: {
                    type: 'object',
                    properties: {
                      lat: { type: 'number' },
                      lng: { type: 'number' },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Registered with JWT token' },
          409: { description: 'Email already exists' },
        },
      },
    },
    '/api/auth/login': {
      post: {
        summary: 'Login and get JWT token',
        tags: ['Auth'],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Authenticated' },
          401: { description: 'Invalid credentials' },
        },
      },
    },
    '/api/auth/me': {
      get: {
        summary: 'Get current authenticated user',
        tags: ['Auth'],
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'Current user' },
          401: { description: 'Unauthorized' },
        },
      },
    },
    '/api/eval/actors': {
      post: {
        summary: 'Eval test hook: bulk-create actors with JWT tokens',
        tags: ['Eval'],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['near'],
                properties: {
                  riders: { type: 'integer', default: 0 },
                  restaurants: { type: 'integer', default: 0 },
                  customers: { type: 'integer', default: 0 },
                  near: {
                    type: 'object',
                    required: ['lat', 'lng'],
                    properties: {
                      lat: { type: 'number' },
                      lng: { type: 'number' },
                    },
                  },
                  rider_capacity: { type: 'integer', default: 2 },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Created actors and tokens' },
        },
      },
    },
    '/api/orders': {
      post: {
        summary: 'Create a new order (idempotent via Idempotency-Key header)',
        tags: ['Orders'],
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            in: 'header',
            name: 'Idempotency-Key',
            required: true,
            schema: { type: 'string' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['restaurantId', 'items', 'deliveryLocation'],
                properties: {
                  restaurantId: { type: 'string' },
                  items: {
                    type: 'array',
                    items: {
                      type: 'object',
                      required: ['name', 'quantity', 'price'],
                      properties: {
                        name: { type: 'string' },
                        quantity: { type: 'integer' },
                        price: { type: 'number' },
                      },
                    },
                  },
                  total: { type: 'number' },
                  deliveryLocation: {
                    type: 'object',
                    required: ['lat', 'lng'],
                    properties: {
                      lat: { type: 'number' },
                      lng: { type: 'number' },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Order created' },
          400: { description: 'Missing Idempotency-Key or validation error' },
          409: { description: 'Idempotency key reused with different payload' },
        },
      },
    },
    '/api/orders/{id}': {
      get: {
        summary: 'Get order by ID',
        tags: ['Orders'],
        security: [{ bearerAuth: [] }],
        parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Order details' },
          404: { description: 'Order not found' },
        },
      },
    },
    '/api/orders/{id}/status': {
      post: {
        summary: 'Transition order status (enforces state machine & roles)',
        tags: ['Orders'],
        security: [{ bearerAuth: [] }],
        parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['status'],
                properties: {
                  status: {
                    type: 'string',
                    enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
                  },
                  reason: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Order status updated' },
          409: { description: 'Illegal state transition or payment required' },
        },
      },
    },
    '/api/orders/{id}/track': {
      get: {
        summary: 'Subscribe to live order status, rider location, and ETA via SSE',
        tags: ['Orders'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: 'path', name: 'id', required: true, schema: { type: 'string' } },
          {
            in: 'query',
            name: 'token',
            required: false,
            description: 'Optional JWT token for browser EventSource',
            schema: { type: 'string' },
          },
        ],
        responses: {
          200: { description: 'text/event-stream SSE feed' },
          403: { description: 'Forbidden' },
        },
      },
    },
    '/api/payments/webhook': {
      post: {
        summary: 'Signed payment webhook (HMAC-SHA256)',
        tags: ['Payments'],
        parameters: [
          {
            in: 'header',
            name: 'X-Signature',
            required: true,
            schema: { type: 'string', example: 't=1700000000,v1=<hex>' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['id', 'type', 'data'],
                properties: {
                  id: { type: 'string' },
                  type: { type: 'string', enum: ['payment.succeeded', 'payment.failed'] },
                  data: {
                    type: 'object',
                    required: ['order_id', 'amount'],
                    properties: {
                      order_id: { type: 'string' },
                      amount: { type: 'number' },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Webhook processed (idempotently)' },
          401: { description: 'Invalid or expired signature' },
        },
      },
    },
    '/api/riders/{id}/location': {
      post: {
        summary: 'Ingest rider GPS ping (updates Redis GEO & 60s heartbeat)',
        tags: ['Riders'],
        security: [{ bearerAuth: [] }],
        parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['lat', 'lng'],
                properties: {
                  lat: { type: 'number' },
                  lng: { type: 'number' },
                  speedKmh: { type: 'number' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Location ingested' },
          403: { description: 'Forbidden' },
        },
      },
    },
    '/api/riders/{id}/offers': {
      get: {
        summary: 'List active pending dispatch offers for a rider',
        tags: ['Riders'],
        security: [{ bearerAuth: [] }],
        parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Active offers: { offers: [{ offer_id, order_id }] }' },
        },
      },
    },
    '/api/riders/{id}/offers/{offerId}/accept': {
      post: {
        summary: 'Accept a pending dispatch offer (race-safe, capacity-checked)',
        tags: ['Riders'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { in: 'path', name: 'id', required: true, schema: { type: 'string' } },
          { in: 'path', name: 'offerId', required: true, schema: { type: 'string' } },
        ],
        responses: {
          200: { description: 'Offer accepted and order assigned' },
          409: { description: 'Offer expired, rider at capacity, or order already assigned' },
        },
      },
    },
    '/api/support/ask': {
      post: {
        summary: 'Grounded AI support for order status & delay classification',
        tags: ['Support'],
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['orderId', 'question'],
                properties: {
                  orderId: { type: 'string' },
                  question: { type: 'string', example: 'Where is my order and why is it late?' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Grounded answer with toolCalls and delayClassification' },
          403: { description: 'Forbidden' },
        },
      },
    },
  },
};
