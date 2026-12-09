import { ArgumentsHost, BadRequestException, NotFoundException } from '@nestjs/common';
import { QuotaExceededException } from '../../modules/quotas/quota-exceeded.exception';
import { QuotaMetric } from '../../modules/quotas/entities/usage-quota.entity';
import { AllExceptionsFilter } from './http-exception.filter';

function host() {
  const response = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
    setHeader: jest.fn(),
  };
  const request = { url: '/a2a/request', method: 'POST', headers: { 'x-request-id': 'req-1' } };
  const args = {
    switchToHttp: () => ({ getResponse: () => response, getRequest: () => request }),
  } as unknown as ArgumentsHost;
  return { args, response };
}

describe('AllExceptionsFilter', () => {
  const filter = new AllExceptionsFilter();

  it('passes a quota breach through with details and Retry-After', () => {
    const { args, response } = host();
    const breach = {
      quotaId: 'q-1',
      metric: QuotaMetric.REQUESTS,
      limit: '10',
      used: '10',
      requested: '1',
      windowSeconds: 60,
      retryAfterSeconds: 17,
    };

    filter.catch(new QuotaExceededException(breach), args);

    expect(response.status).toHaveBeenCalledWith(429);
    expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '17');
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 429,
        error: 'Too Many Requests',
        details: breach,
        requestId: 'req-1',
      }),
    );
  });

  it('keeps ordinary errors free of details and Retry-After', () => {
    const { args, response } = host();

    filter.catch(new NotFoundException('Agent x not found'), args);

    expect(response.setHeader).not.toHaveBeenCalled();
    expect(response.json.mock.calls[0][0]).not.toHaveProperty('details');
    expect(response.json.mock.calls[0][0]).toMatchObject({ statusCode: 404, message: 'Agent x not found' });
  });

  it('keeps validation messages as a list', () => {
    const { args, response } = host();

    filter.catch(new BadRequestException(['limit must be a non-negative integer']), args);

    expect(response.json.mock.calls[0][0].message).toEqual(['limit must be a non-negative integer']);
  });

  it('hides unexpected errors behind a 500', () => {
    const { args, response } = host();

    filter.catch(new Error('relation "x" does not exist'), args);

    expect(response.status).toHaveBeenCalledWith(500);
  });
});
