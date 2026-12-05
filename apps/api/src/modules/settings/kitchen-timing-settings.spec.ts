import { BadRequestException } from '@nestjs/common';
import { normalizeKitchenTiming, resolveKitchenTiming } from './kitchen-timing-settings';
describe('kitchen timing settings', () => {
  it('defaults without creating a setting', () => {
    expect(resolveKitchenTiming(null)).toEqual({ attention:20, delayed:25, source:'default' });
  });
  it('resolves a persisted valid policy', () => {
    expect(resolveKitchenTiming({attention:15,delayed:30})).toEqual({attention:15,delayed:30,source:'settings'});
  });
  it.each([{attention:0,delayed:25},{attention:20,delayed:20},{attention:25,delayed:20},{attention:20,delayed:181},{attention:20.5,delayed:25},{attention:'20',delayed:25},{attention:20,delayed:25,extra:true},[],null])('rejects invalid settings %j', value => {
    expect(()=>normalizeKitchenTiming(value)).toThrow(BadRequestException);
  });
});
