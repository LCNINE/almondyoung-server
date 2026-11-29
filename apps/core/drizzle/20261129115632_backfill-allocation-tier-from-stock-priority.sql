UPDATE fulfillment_order_items item
   SET allocation_tier = 'priority'
  FROM fulfillment_orders fo
 WHERE fo.id = item.fulfillment_order_id
   AND fo.stock_allocation = 'priority'
   AND item.allocation_tier = 'normal';
