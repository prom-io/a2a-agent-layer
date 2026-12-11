import { Controller, Get, Post, Param, Body, Query, ParseUUIDPipe } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiParam, ApiQuery } from '@nestjs/swagger';
import { PricingService, TariffQuote } from './pricing.service';
import { CreateTariffDto, QuoteDto } from './dto/create-tariff.dto';
import { Tariff } from './entities/tariff.entity';

@ApiTags('tariffs')
@Controller('tariffs')
export class PricingController {
  constructor(private readonly pricingService: PricingService) {}

  @Post()
  @ApiOperation({ summary: 'Create a tariff for a service' })
  @ApiResponse({ status: 201, description: 'Tariff created' })
  @ApiResponse({ status: 400, description: 'Invalid tariff payload or tier breakpoints' })
  async create(@Body() body: CreateTariffDto): Promise<Tariff> {
    return this.pricingService.create(body);
  }

  @Get()
  @ApiOperation({ summary: 'List tariffs, optionally for a single service' })
  @ApiQuery({ name: 'serviceId', required: false, description: 'Only tariffs of this service (UUID)' })
  @ApiResponse({ status: 200, description: 'List of tariffs' })
  async findAll(
    @Query('serviceId', new ParseUUIDPipe({ optional: true })) serviceId?: string,
  ): Promise<Tariff[]> {
    return this.pricingService.findAll({ serviceId });
  }

  @Post(':id/quote')
  @ApiOperation({ summary: 'Price a number of units under a tariff, with its tier breakdown' })
  @ApiParam({ name: 'id', description: 'Tariff UUID' })
  @ApiResponse({ status: 201, description: 'Exact total and one line per tier used' })
  @ApiResponse({ status: 404, description: 'Tariff not found' })
  async quote(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: QuoteDto,
  ): Promise<TariffQuote> {
    return this.pricingService.quote(id, body.units);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get tariff by ID' })
  @ApiParam({ name: 'id', description: 'Tariff UUID' })
  @ApiResponse({ status: 200, description: 'Tariff found' })
  @ApiResponse({ status: 404, description: 'Tariff not found' })
  async findOne(@Param('id') id: string): Promise<Tariff | null> {
    return this.pricingService.findOne(id);
  }
}
