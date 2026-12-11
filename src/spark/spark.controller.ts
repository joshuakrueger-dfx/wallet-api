import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Optional,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { AuthenticatedRequest, SessionGuard } from '../auth/session.guard';
import { PaymentConfirmationService } from '../payment-confirmation/payment-confirmation.service';
import { SparkFamilyGuard } from './spark-family.guard';
import {
  AnswerSignRequestDto,
  CreateSparkReceiveDto,
  CreateSparkSendDto,
  RefuseSignRequestDto,
  SignRequestsQueryDto,
  SignSparkSendDto,
  SparkIdentityChallengeDto,
  SparkPaymentsQueryDto,
  StartSparkSessionDto,
  queryNumber,
} from './spark.dto';
import { SparkService } from './spark.service';

/**
 * The Spark routes of the device (docs/spark-spike.md, step S1). Every route answers from the database of wallet-api
 * only; the sync service runs the Breez SDK and talks to Spark (docs/architecture-rule.md). All of them answer 403
 * `WalletFamilyDisabled` while the spark family is off, before the session token is checked or looked up.
 */
@ApiTags('spark')
@ApiBearerAuth()
// The family check comes first: while spark is off, every route answers 403 before any token check or lookup.
@UseGuards(SparkFamilyGuard, SessionGuard)
@Controller('wallet/spark')
export class SparkController {
  constructor(
    private readonly spark: SparkService,
    // Provided by the application (PaymentConfirmationModule); a controller built without it asks for no passkey
    // assertion before a send's signature, as before the feature `paymentConfirmation`.
    @Optional() private readonly confirmations?: PaymentConfirmationService,
  ) {}

  @Post('identity-challenge')
  identityChallenge(@Req() request: AuthenticatedRequest, @Body() dto: SparkIdentityChallengeDto) {
    return this.spark.issueIdentityChallenge(request.walletAccountId as string, dto.identityPublicKey, dto.purpose);
  }

  @Put('session')
  startSession(@Req() request: AuthenticatedRequest, @Body() dto: StartSparkSessionDto) {
    return this.spark.startSession(request.walletAccountId as string, dto.identityPublicKey, {
      challenge: dto.challenge,
      signature: dto.signature,
    });
  }

  @Delete('session')
  @HttpCode(204)
  async endSession(@Req() request: AuthenticatedRequest): Promise<void> {
    await this.spark.endSession(request.walletAccountId as string);
  }

  @Get('state')
  state(@Req() request: AuthenticatedRequest) {
    return this.spark.state(request.walletAccountId as string);
  }

  @Get('sign-requests')
  signRequests(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
    @Query() query: SignRequestsQueryDto,
  ) {
    const signal = { aborted: false };
    // `close` also follows a normal answer; only a close before the answer was written means the client has gone.
    response.on('close', () => {
      if (!response.writableFinished) {
        signal.aborted = true;
      }
    });
    return this.spark.signRequests(request.walletAccountId as string, queryNumber(query.waitSeconds) ?? 0, signal);
  }

  @Post('sign-requests/:id/answer')
  @HttpCode(204)
  async answer(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AnswerSignRequestDto,
  ): Promise<void> {
    await this.spark.answerSignRequest(request.walletAccountId as string, id, dto.answer);
  }

  @Post('sign-requests/:id/refusal')
  @HttpCode(204)
  async refuse(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RefuseSignRequestDto,
  ): Promise<void> {
    await this.spark.refuseSignRequest(request.walletAccountId as string, id, dto.code);
  }

  @Get('payments')
  payments(@Req() request: AuthenticatedRequest, @Query() query: SparkPaymentsQueryDto) {
    return this.spark.payments(request.walletAccountId as string, queryNumber(query.offset), queryNumber(query.limit));
  }

  @Post('receive')
  createReceive(@Req() request: AuthenticatedRequest, @Body() dto: CreateSparkReceiveDto) {
    return this.spark.createReceive(request.walletAccountId as string, dto);
  }

  @Get('receive/:id')
  receive(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.spark.receive(request.walletAccountId as string, id);
  }

  @Post('send')
  createSend(@Req() request: AuthenticatedRequest, @Body() dto: CreateSparkSendDto) {
    return this.spark.createSend(request.walletAccountId as string, dto);
  }

  @Get('send/:id')
  send(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.spark.send(request.walletAccountId as string, id);
  }

  /**
   * While the account's setting "passkey before every payment" is on (README, "Payment confirmation"), the signature
   * is stored only with `confirmation`, a fresh passkey assertion of this session for this send (403
   * `PaymentConfirmationRequired` without it); the assertion is used up before the signature is stored.
   */
  @Post('send/:id/signature')
  async signSend(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SignSparkSendDto,
  ) {
    const accountId = request.walletAccountId as string;
    const confirmed = await this.confirmations?.require(
      accountId,
      request.walletSessionKey as string,
      'spark',
      id,
      dto.confirmation,
    );
    await confirmed?.use();
    return this.spark.signSend(accountId, id, dto.signature);
  }

  @Post('send/:id/refusal')
  refuseSend(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RefuseSignRequestDto,
  ) {
    return this.spark.refuseSend(request.walletAccountId as string, id, dto.code);
  }
}
