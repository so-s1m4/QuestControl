function amount(...values){
  for(const value of values){
    if(typeof value!=="number" && !(typeof value==="string"&&value.trim()))continue;
    const n=Number(value);
    if(Number.isFinite(n)&&n>=0)return n;
  }
}

// The final order belongs to the booked slot. Neither the ARVI launch clock
// nor today's product list price determines the amount collected.
export function vrBookingPricing(booking,promoCode,reason){
  const order=booking.order??{};
  const discount=order.discount && typeof order.discount==="object"?order.discount:booking.discount??{};
  const promo=order.promotion??booking.promotion??booking.coupon??{};
  const players=Math.max(1,Number(booking.size)||1);
  const net=Math.round(amount(order.total_amount,order.total,booking.total_amount,booking.total,0)*100);
  const kind=discount.type??order.discount_type??"";
  const percentType=/percent|%/i.test(kind);
  const percentText=[discount.value,order.discount,order.discount_percent,reason].map(v=>
    String(v??"").match(/(?:^|\s)(\d+(?:[.,]\d+)?)\s*%/)?.[1]?.replace(",",".")).find(Boolean);
  const percent=amount(order.discount_percent,order.discount_percentage,order.promo_discount_percent,
    booking.discount_percent,booking.discount_percentage,discount.percent,discount.percentage,
    promo.percent,promo.percentage,percentText,percentType?discount.value??order.discount:undefined);
  const explicit=amount(order.discount_amount,order.discount_total,order.promo_discount_amount,
    order.promocode_discount_amount,booking.discount_amount,booking.discount_total,discount.amount);
  const before=amount(order.total_before_discount,order.subtotal_before_discount,order.amount_before_discount);
  const slotPrice=amount(order.price_per_person,order.unit_price,booking.price_per_person,booking.unit_price);
  const code=promoCode||discount.code||promo.code||"";
  let saved=0;
  if(code||reason||percent>0){
    if(explicit>0)saved=Math.round(explicit*100);
    else if(before!=null && before*100>=net)saved=Math.round(before*100)-net;
    else if(percent>0&&percent<=100){
      const gross=Math.round(slotPrice*players*100);
      if(Math.abs(Math.round(gross*(100-percent)/100)-net)<=1)saved=Math.max(0,gross-net);
      else if(percent<100)saved=Math.round(net*percent/(100-percent));
    }else if(!percentType&&percent==null){
      // Do not treat an untyped promo value (e.g. 50) as euros.
      if(/fixed|amount|money/i.test(kind))saved=Math.round(amount(order.discount,discount.value,0)*100);
      else if(slotPrice!=null && code)saved=Math.max(0,Math.round(slotPrice*players*100)-net);
    }
  }
  return {pricePerPerson:(net+saved)/(100*players),total:net/100,discountAmount:saved/100,
    discountReason:reason||(code?"Promocode "+code:percent>0?percent+"%":""),promoCode:code};
}
