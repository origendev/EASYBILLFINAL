/* Pure subscription timing rules shared by the admin UI and unit tests. */
(function(root){
  const DAY=86400000,GRACE_DAYS=3;
  const epoch=value=>value instanceof Date?value.getTime():new Date(value).getTime();
  root.EasyBillSubscriptionDomain={
    GRACE_DAYS,
    classify(expiresAt,accessMode='normal',now=Date.now()){
      if(accessMode==='blocked')return 'suspended';if(!expiresAt)return 'unsubscribed';
      const expiry=epoch(expiresAt),current=epoch(now);if(!Number.isFinite(expiry)||!Number.isFinite(current))return 'unknown';
      if(expiry>=current)return 'active';if(expiry+GRACE_DAYS*DAY>=current)return 'grace';return 'expired';
    },
    renewalStart(expiresAt,now=Date.now()){
      const current=epoch(now),expiry=expiresAt?epoch(expiresAt):NaN;
      return Number.isFinite(expiry)&&expiry+GRACE_DAYS*DAY>=current?new Date(expiry):new Date(current);
    },
    expiryFrom(startAt,durationDays){
      const start=epoch(startAt),days=Number(durationDays);if(!Number.isFinite(start)||!Number.isInteger(days)||days<1||days>3650)throw new Error('Invalid subscription period.');return new Date(start+days*DAY);
    },
    reminderForDay(daysUntilExpiry){if([7,3,1,0].includes(daysUntilExpiry))return `expiry-${daysUntilExpiry}`;if(daysUntilExpiry<0&&daysUntilExpiry>=-GRACE_DAYS)return `grace-${Math.abs(daysUntilExpiry)}`;if(daysUntilExpiry===-(GRACE_DAYS+1))return 'grace-ended';return null;}
  };
})(typeof window!=='undefined'?window:globalThis);
